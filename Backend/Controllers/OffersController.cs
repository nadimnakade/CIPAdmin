using System.Data;
using System.IO.Compression;
using System.Text.Json;
using CIPAdmin.Backend.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace CIPAdmin.Backend.Controllers;

public sealed class OfferForm
{
    public string? OfferType { get; set; }
    public string? Title { get; set; }
    public string? ContentMode { get; set; }
    public string? ContentJson { get; set; }
    public string? FromDate { get; set; }
    public string? ToDate { get; set; }
    public List<IFormFile> Files { get; set; } = new();
    public List<string> RemoveFileIds { get; set; } = new();
    // Preserve compatibility with the previous single-file frontend.
    public IFormFile? File { get; set; }
}

[ApiController]
[Route("api/offers")]
[Authorize(Policy = "Admin")]
public sealed class OffersController : ControllerBase
{
    private const long MaxFileBytes = 20 * 1024 * 1024;
    // Stay below IIS's default 30 MB request limit, including multipart overhead.
    private const long MaxTotalBytes = 25 * 1024 * 1024;
    private const int MaxFiles = 10;
    private readonly IDbContext _db;
    private readonly IConfiguration _config;
    private readonly IWebHostEnvironment _environment;
    private readonly ILogger<OffersController> _logger;

    public OffersController(IDbContext db, IConfiguration config, IWebHostEnvironment environment, ILogger<OffersController> logger)
    {
        _db = db;
        _config = config;
        _environment = environment;
        _logger = logger;
    }

    [HttpGet]
    public async Task<IActionResult> List([FromQuery] int page = 1, [FromQuery] int pageSize = 20,
        [FromQuery] string? offerType = null, [FromQuery] string? search = null,
        [FromQuery] string? sortBy = null, [FromQuery] string? sortDir = null)
    {
        page = Math.Clamp(page, 1, 100000);
        pageSize = Math.Clamp(pageSize, 1, 100);
        offerType = offerType?.Trim().ToUpperInvariant();
        if (offerType is not null and not ("BANK" or "CONTEST")) return BadRequest(new { error = "Invalid offer type." });
        search = search?.Trim();
        if (search?.Length > 100) return BadRequest(new { error = "Search is too long." });

        // Never put client-provided text directly into ORDER BY. Only these
        // known columns can be selected; values remain SQL parameters below.
        var sortColumn = sortBy?.Trim().ToLowerInvariant() switch
        {
            "title" => "TITLE",
            "offertype" => "OFFER_TYPE",
            "contentmode" => "CONTENT_MODE",
            "todate" => "TO_DATE",
            "updatedat" => "UPDATED_AT",
            _ => "FROM_DATE"
        };
        var direction = string.Equals(sortDir, "asc", StringComparison.OrdinalIgnoreCase) ? "ASC" : "DESC";

        var sql = @"
            SELECT COUNT_BIG(*) AS TOTAL FROM dbo.TBL_CIP_OFFERS
            WHERE (@type IS NULL OR OFFER_TYPE = @type)
              AND (@search IS NULL OR TITLE LIKE @search ESCAPE '\' OR ORIGINAL_FILE_NAME LIKE @search ESCAPE '\' OR FILES_JSON LIKE @search ESCAPE '\');
            SELECT OFFER_ID, OFFER_TYPE, TITLE, CONTENT_MODE, ORIGINAL_FILE_NAME,
                   STORED_FILE_NAME, CONTENT_TYPE, FILE_SIZE, FILES_JSON,
                   FROM_DATE, TO_DATE, CREATED_AT, UPDATED_AT
            FROM dbo.TBL_CIP_OFFERS
            WHERE (@type IS NULL OR OFFER_TYPE = @type)
              AND (@search IS NULL OR TITLE LIKE @search ESCAPE '\' OR ORIGINAL_FILE_NAME LIKE @search ESCAPE '\' OR FILES_JSON LIKE @search ESCAPE '\')
            ORDER BY " + sortColumn + " " + direction + @", OFFER_ID DESC
            OFFSET @offset ROWS FETCH NEXT @take ROWS ONLY;";
        var escapedSearch = search is null or "" ? null : "%" + search.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
        var result = await _db.QuerySetAsync(sql, p =>
        {
            p.AddWithValue("@type", (object?)offerType ?? DBNull.Value);
            p.AddWithValue("@search", (object?)escapedSearch ?? DBNull.Value);
            p.AddWithValue("@offset", (page - 1) * pageSize);
            p.AddWithValue("@take", pageSize);
        }, HttpContext.RequestAborted);
        var total = Convert.ToInt64(result.Tables[0].Rows[0]["TOTAL"]);
        return Ok(new { total, page, pageSize, rows = result.Tables[1].Rows.Cast<DataRow>().Select(MapSummary) });
    }

    [HttpGet("{id:int}")]
    public async Task<IActionResult> Get(int id)
    {
        var row = await Find(id);
        return row is null ? NotFound() : Ok(MapDetail(row));
    }

    [HttpPost]
    [RequestSizeLimit(MaxTotalBytes + 1024 * 1024)]
    public async Task<IActionResult> Create([FromForm] OfferForm form)
    {
        var validation = Validate(form);
        if (validation is not null) return BadRequest(new { error = validation });
        var incoming = IncomingFiles(form);
        if (form.ContentMode == "FILE" && incoming.Count == 0) return BadRequest(new { error = "Choose at least one attachment." });
        List<StoredFile> saved;
        try { saved = await SaveFiles(incoming); }
        catch (BadHttpRequestException ex) { return BadRequest(new { error = ex.Message }); }
        try
        {
            var employee = int.Parse(User.FindFirst("empCode")!.Value);
            var id = await _db.ScalarAsync(@"
                INSERT dbo.TBL_CIP_OFFERS (OFFER_TYPE, TITLE, CONTENT_MODE, CONTENT_JSON,
                    ORIGINAL_FILE_NAME, STORED_FILE_NAME, CONTENT_TYPE, FILE_SIZE, FILES_JSON,
                    FROM_DATE, TO_DATE, CREATED_BY, UPDATED_BY)
                OUTPUT INSERTED.OFFER_ID
                VALUES (@type, @title, @mode, @json, @original, @stored, @mime, @size, @files,
                    @from, @to, @employee, @employee)", p => Bind(p, form, saved, employee), HttpContext.RequestAborted);
            return CreatedAtAction(nameof(Get), new { id = Convert.ToInt32(id) }, new { id = Convert.ToInt32(id) });
        }
        catch
        {
            foreach (var file in saved) DeleteStoredFile(file.StoredName);
            throw;
        }
    }

    [HttpPut("{id:int}")]
    [RequestSizeLimit(MaxTotalBytes + 1024 * 1024)]
    public async Task<IActionResult> Update(int id, [FromForm] OfferForm form)
    {
        var existing = await Find(id);
        if (existing is null) return NotFound();
        var validation = Validate(form);
        if (validation is not null) return BadRequest(new { error = validation });
        var oldFiles = FilesFromRow(existing);
        var removals = form.RemoveFileIds.ToHashSet(StringComparer.Ordinal);
        if (removals.Any(name => oldFiles.All(file => file.StoredName != name)))
            return BadRequest(new { error = "An attachment selected for removal does not belong to this offer." });
        var incoming = IncomingFiles(form);
        var retained = form.ContentMode == "FILE"
            ? oldFiles.Where(file => !removals.Contains(file.StoredName)).ToList()
            : new List<StoredFile>();
        if (retained.Count + incoming.Count > MaxFiles || retained.Sum(file => file.Size) + incoming.Sum(file => file.Length) > MaxTotalBytes)
            return BadRequest(new { error = "An offer may have up to 10 files totaling 25 MB." });
        if (form.ContentMode == "FILE" && retained.Count + incoming.Count == 0)
            return BadRequest(new { error = "Keep or upload at least one attachment." });
        List<StoredFile> saved;
        try { saved = await SaveFiles(incoming); }
        catch (BadHttpRequestException ex) { return BadRequest(new { error = ex.Message }); }
        var activeFiles = retained.Concat(saved).ToList();
        try
        {
            var employee = int.Parse(User.FindFirst("empCode")!.Value);
            var affected = await _db.ExecuteAsync(@"
                UPDATE dbo.TBL_CIP_OFFERS SET OFFER_TYPE=@type, TITLE=@title, CONTENT_MODE=@mode,
                    CONTENT_JSON=@json, ORIGINAL_FILE_NAME=@original, STORED_FILE_NAME=@stored,
                    CONTENT_TYPE=@mime, FILE_SIZE=@size, FILES_JSON=@files, FROM_DATE=@from, TO_DATE=@to,
                    UPDATED_BY=@employee, UPDATED_AT=SYSUTCDATETIME()
                WHERE OFFER_ID=@id", p =>
            {
                Bind(p, form, activeFiles, employee);
                p.AddWithValue("@id", id);
            }, HttpContext.RequestAborted);
            if (affected == 0) { foreach (var file in saved) DeleteStoredFile(file.StoredName); return NotFound(); }
            foreach (var old in oldFiles.Where(file => activeFiles.All(active => active.StoredName != file.StoredName)))
                DeleteStoredFile(old.StoredName);
            return NoContent();
        }
        catch
        {
            foreach (var file in saved) DeleteStoredFile(file.StoredName);
            throw;
        }
    }

    [HttpDelete("{id:int}")]
    public async Task<IActionResult> Delete(int id)
    {
        var existing = await Find(id);
        if (existing is null) return NotFound();
        var affected = await _db.ExecuteAsync("DELETE dbo.TBL_CIP_OFFERS WHERE OFFER_ID=@id",
            p => p.AddWithValue("@id", id), HttpContext.RequestAborted);
        if (affected == 0) return NotFound();
        foreach (var file in FilesFromRow(existing)) DeleteStoredFile(file.StoredName);
        return NoContent();
    }

    [HttpGet("{id:int}/file")]
    public async Task<IActionResult> Download(int id) => await DownloadFile(id, null);

    [HttpGet("{id:int}/files/{fileId}")]
    public async Task<IActionResult> DownloadAttachment(int id, string fileId) => await DownloadFile(id, fileId);

    private async Task<IActionResult> DownloadFile(int id, string? fileId)
    {
        var existing = await Find(id);
        if (existing is null || existing["CONTENT_MODE"].ToString() != "FILE") return NotFound();
        var file = fileId is null ? FilesFromRow(existing).FirstOrDefault()
            : FilesFromRow(existing).FirstOrDefault(candidate => candidate.StoredName == fileId);
        if (file is null) return NotFound();
        var stored = file.StoredName;
        if (Path.GetFileName(stored) != stored) return NotFound();
        var path = Path.Combine(StorageRoot(), stored);
        if (!System.IO.File.Exists(path)) return NotFound(new { error = "Attachment is missing from storage." });
        Response.Headers["X-Content-Type-Options"] = "nosniff";
        return PhysicalFile(path, file.Mime, file.OriginalName);
    }

    private async Task<DataRow?> Find(int id)
    {
        var table = await _db.QueryAsync("SELECT * FROM dbo.TBL_CIP_OFFERS WHERE OFFER_ID=@id",
            p => p.AddWithValue("@id", id), HttpContext.RequestAborted);
        return table.Rows.Count == 0 ? null : table.Rows[0];
    }

    private static object MapSummary(DataRow r) => new
    {
        id = Convert.ToInt32(r["OFFER_ID"]), offerType = r["OFFER_TYPE"].ToString(),
        title = r["TITLE"].ToString(), contentMode = r["CONTENT_MODE"].ToString(),
        fileName = r["ORIGINAL_FILE_NAME"] == DBNull.Value ? null : r["ORIGINAL_FILE_NAME"].ToString(),
        fileCount = FilesFromRow(r).Count,
        fromDate = Convert.ToDateTime(r["FROM_DATE"]).ToString("yyyy-MM-dd"),
        toDate = Convert.ToDateTime(r["TO_DATE"]).ToString("yyyy-MM-dd"),
        createdAt = Convert.ToDateTime(r["CREATED_AT"]), updatedAt = Convert.ToDateTime(r["UPDATED_AT"])
    };

    private static object MapDetail(DataRow r) => new
    {
        id = Convert.ToInt32(r["OFFER_ID"]), offerType = r["OFFER_TYPE"].ToString(),
        title = r["TITLE"].ToString(), contentMode = r["CONTENT_MODE"].ToString(),
        contentJson = r["CONTENT_JSON"] == DBNull.Value ? null : r["CONTENT_JSON"].ToString(),
        fileName = r["ORIGINAL_FILE_NAME"] == DBNull.Value ? null : r["ORIGINAL_FILE_NAME"].ToString(),
        files = FilesFromRow(r).Select(file => new { id = file.StoredName, name = file.OriginalName, size = file.Size, contentType = file.Mime }),
        fromDate = Convert.ToDateTime(r["FROM_DATE"]).ToString("yyyy-MM-dd"),
        toDate = Convert.ToDateTime(r["TO_DATE"]).ToString("yyyy-MM-dd")
    };

    private static string? Validate(OfferForm f)
    {
        f.OfferType = f.OfferType?.Trim().ToUpperInvariant();
        f.ContentMode = f.ContentMode?.Trim().ToUpperInvariant();
        f.Title = f.Title?.Trim();
        if (f.OfferType is not ("BANK" or "CONTEST")) return "Choose Bank Offer or Contest Offer.";
        if (f.ContentMode is not ("FILE" or "EDITOR")) return "Choose upload or editor.";
        if (string.IsNullOrWhiteSpace(f.Title) || f.Title.Length > 200) return "Enter a title of up to 200 characters.";
        if (f.RemoveFileIds.Count > MaxFiles) return "Too many attachment removals.";
        if (!DateOnly.TryParseExact(f.FromDate, "yyyy-MM-dd", out var from)
            || !DateOnly.TryParseExact(f.ToDate, "yyyy-MM-dd", out var to) || from > to)
            return "Enter a valid from/to date range.";
        if (f.ContentMode == "EDITOR")
        {
            if (IncomingFiles(f).Count > 0) return "Editor offers cannot also contain an attachment.";
            if (!ValidDocument(f.ContentJson)) return "Add formatted offer content (maximum 50,000 characters).";
        }
        else
        {
            f.ContentJson = null;
            var incoming = IncomingFiles(f);
            if (incoming.Count > MaxFiles || incoming.Sum(file => file.Length) > MaxTotalBytes)
                return "An offer may have up to 10 files totaling 25 MB.";
            if (incoming.Any(file => file.Length == 0 || file.Length > MaxFileBytes))
                return "Each file must be between 1 byte and 20 MB.";
        }
        return null;
    }

    private static List<IFormFile> IncomingFiles(OfferForm form)
    {
        var files = form.Files ?? new List<IFormFile>();
        if (form.File is not null) files = files.Append(form.File).ToList();
        return files;
    }

    // The editor stores data, not HTML. Only these text and formatting fields are accepted.
    private static bool ValidDocument(string? json)
    {
        if (string.IsNullOrWhiteSpace(json) || json.Length > 200_000) return false;
        try
        {
            using var document = JsonDocument.Parse(json);
            if (document.RootElement.ValueKind != JsonValueKind.Array || document.RootElement.GetArrayLength() is < 1 or > 300) return false;
            var characters = 0;
            foreach (var block in document.RootElement.EnumerateArray())
            {
                if (block.ValueKind != JsonValueKind.Object || !block.TryGetProperty("type", out var type)
                    || type.GetString() is not ("p" or "h2" or "h3" or "ul" or "ol")) return false;
                if (!block.TryGetProperty("align", out var align) || align.GetString() is not ("left" or "center" or "right")) return false;
                if (!block.TryGetProperty("runs", out var runs) || runs.ValueKind != JsonValueKind.Array || runs.GetArrayLength() > 500) return false;
                foreach (var run in runs.EnumerateArray())
                {
                    if (run.ValueKind != JsonValueKind.Object || !run.TryGetProperty("text", out var text)
                        || text.ValueKind != JsonValueKind.String) return false;
                    characters += text.GetString()!.Length;
                    if (characters > 50_000) return false;
                    foreach (var mark in new[] { "bold", "italic", "underline" })
                        if (run.TryGetProperty(mark, out var value) && value.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return false;
                }
            }
            return characters > 0;
        }
        catch (JsonException) { return false; }
        catch (InvalidOperationException) { return false; }
    }

    private string StorageRoot()
    {
        var configured = _config["Offers:StoragePath"];
        var root = string.IsNullOrWhiteSpace(configured) ? Path.Combine(_environment.ContentRootPath, "App_Data", "offers") : configured;
        return Path.GetFullPath(root);
    }

    private sealed record StoredFile(string OriginalName, string StoredName, string Mime, long Size);

    private static List<StoredFile> FilesFromRow(DataRow row)
    {
        if (row.Table.Columns.Contains("FILES_JSON") && row["FILES_JSON"] != DBNull.Value)
        {
            try { return JsonSerializer.Deserialize<List<StoredFile>>(row["FILES_JSON"].ToString()!) ?? new(); }
            catch (JsonException) { /* Fall back to the legacy first-file metadata. */ }
        }
        return StoredFromRow(row) is { } legacy ? new List<StoredFile> { legacy } : new();
    }

    private async Task<List<StoredFile>> SaveFiles(IReadOnlyList<IFormFile> files)
    {
        var saved = new List<StoredFile>();
        try
        {
            foreach (var file in files) saved.Add(await SaveFile(file));
            return saved;
        }
        catch
        {
            foreach (var file in saved) DeleteStoredFile(file.StoredName);
            throw;
        }
    }

    private async Task<StoredFile> SaveFile(IFormFile file)
    {
        var extension = Path.GetExtension(file.FileName).ToLowerInvariant();
        var mime = extension switch
        {
            ".pdf" => "application/pdf",
            ".doc" => "application/msword",
            ".docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ".xls" => "application/vnd.ms-excel",
            ".xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ".csv" => "text/csv",
            ".txt" => "text/plain",
            ".jpg" or ".jpeg" => "image/jpeg",
            ".png" => "image/png",
            ".gif" => "image/gif",
            ".webp" => "image/webp",
            ".bmp" => "image/bmp",
            ".tif" or ".tiff" => "image/tiff",
            ".avif" => "image/avif",
            ".heic" => "image/heic",
            ".heif" => "image/heif",
            ".ico" => "image/x-icon",
            _ => null
        };
        if (mime is null) throw new BadHttpRequestException("Unsupported attachment type. Use PDF, images, Word, Excel, CSV or TXT (SVG is not allowed).", 400);
        if (file.Length == 0 || file.Length > MaxFileBytes) throw new BadHttpRequestException("Each file must be between 1 byte and 20 MB.", 400);
        await using var input = file.OpenReadStream();
        using var bytes = new MemoryStream();
        await input.CopyToAsync(bytes, HttpContext.RequestAborted);
        if (bytes.Length == 0 || bytes.Length > MaxFileBytes) throw new BadHttpRequestException("Each file must be between 1 byte and 20 MB.", 400);
        var data = bytes.ToArray();
        var pdf = extension == ".pdf" && data.AsSpan(0, Math.Min(1024, data.Length)).IndexOf("%PDF-"u8) >= 0;
        var ole = extension is ".doc" or ".xls" && data.AsSpan().StartsWith(new byte[] { 0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1 });
        var openXml = false;
        if (extension is ".docx" or ".xlsx")
        {
            try
            {
                using var zip = new ZipArchive(new MemoryStream(data), ZipArchiveMode.Read);
                openXml = zip.GetEntry("[Content_Types].xml") is not null
                    && zip.GetEntry(extension == ".docx" ? "word/document.xml" : "xl/workbook.xml") is not null;
            }
            catch (InvalidDataException) { /* invalid package */ }
        }
        var image = extension switch
        {
            ".jpg" or ".jpeg" => data.AsSpan().StartsWith(new byte[] { 0xFF, 0xD8, 0xFF }),
            ".png" => data.AsSpan().StartsWith(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }),
            ".gif" => data.AsSpan().StartsWith("GIF87a"u8) || data.AsSpan().StartsWith("GIF89a"u8),
            ".webp" => data.Length >= 12 && data.AsSpan().StartsWith("RIFF"u8) && data.AsSpan(8).StartsWith("WEBP"u8),
            ".bmp" => data.AsSpan().StartsWith("BM"u8),
            ".tif" or ".tiff" => data.AsSpan().StartsWith(new byte[] { 0x49, 0x49, 0x2A, 0x00 }) || data.AsSpan().StartsWith(new byte[] { 0x4D, 0x4D, 0x00, 0x2A }),
            ".ico" => data.AsSpan().StartsWith(new byte[] { 0, 0, 1, 0 }),
            ".avif" => IsIsoImage(data, "avif", "avis"),
            ".heic" => IsIsoImage(data, "heic", "heix", "hevc", "hevx"),
            ".heif" => IsIsoImage(data, "mif1", "msf1"),
            _ => false
        };
        var text = false;
        if (extension is ".csv" or ".txt")
        {
            try { text = !new System.Text.UTF8Encoding(false, true).GetString(data).Contains('\0'); }
            catch (System.Text.DecoderFallbackException) { /* Require UTF-8 text. */ }
        }
        if (!pdf && !ole && !openXml && !image && !text)
            throw new BadHttpRequestException("File content does not match its extension or is not valid UTF-8 text.", 400);
        var root = StorageRoot();
        Directory.CreateDirectory(root);
        var storedName = Guid.NewGuid().ToString("N") + extension;
        var storedPath = Path.Combine(root, storedName);
        try { await System.IO.File.WriteAllBytesAsync(storedPath, data, HttpContext.RequestAborted); }
        catch
        {
            try { System.IO.File.Delete(storedPath); } catch (IOException) { /* best effort cleanup */ }
            throw;
        }
        return new StoredFile(Path.GetFileName(file.FileName)[..Math.Min(Path.GetFileName(file.FileName).Length, 255)], storedName, mime, data.Length);
    }

    private static bool IsIsoImage(byte[] data, params string[] brands)
        => data.Length >= 12 && data.AsSpan(4).StartsWith("ftyp"u8)
           && brands.Any(brand => data.AsSpan(8, 4).SequenceEqual(System.Text.Encoding.ASCII.GetBytes(brand)));

    private void DeleteStoredFile(string? name)
    {
        if (string.IsNullOrWhiteSpace(name) || Path.GetFileName(name) != name) return;
        var path = Path.Combine(StorageRoot(), name);
        try { if (System.IO.File.Exists(path)) System.IO.File.Delete(path); }
        catch (IOException ex) { _logger.LogWarning(ex, "Could not remove old offer attachment {StoredName}", name); }
        catch (UnauthorizedAccessException ex) { _logger.LogWarning(ex, "Could not remove old offer attachment {StoredName}", name); }
    }

    private static StoredFile? StoredFromRow(DataRow r)
    {
        var columns = r.Table.Columns;
        if (!columns.Contains("ORIGINAL_FILE_NAME") || !columns.Contains("STORED_FILE_NAME") ||
            !columns.Contains("CONTENT_TYPE") || !columns.Contains("FILE_SIZE") ||
            r["STORED_FILE_NAME"] == DBNull.Value || r["FILE_SIZE"] == DBNull.Value)
            return null;

        return new StoredFile(r["ORIGINAL_FILE_NAME"].ToString()!, r["STORED_FILE_NAME"].ToString()!,
            r["CONTENT_TYPE"].ToString()!, Convert.ToInt64(r["FILE_SIZE"]));
    }

    private static void Bind(Microsoft.Data.SqlClient.SqlParameterCollection p, OfferForm f, IReadOnlyList<StoredFile> files, int employee)
    {
        var file = files.FirstOrDefault();
        p.AddWithValue("@type", f.OfferType!);
        p.AddWithValue("@title", f.Title!);
        p.AddWithValue("@mode", f.ContentMode!);
        p.AddWithValue("@json", f.ContentMode == "EDITOR" ? (object)f.ContentJson! : DBNull.Value);
        p.AddWithValue("@original", (object?)file?.OriginalName ?? DBNull.Value);
        p.AddWithValue("@stored", (object?)file?.StoredName ?? DBNull.Value);
        p.AddWithValue("@mime", (object?)file?.Mime ?? DBNull.Value);
        p.AddWithValue("@size", (object?)file?.Size ?? DBNull.Value);
        p.AddWithValue("@files", files.Count == 0 ? DBNull.Value : JsonSerializer.Serialize(files));
        p.AddWithValue("@from", DateOnly.ParseExact(f.FromDate!, "yyyy-MM-dd").ToDateTime(TimeOnly.MinValue));
        p.AddWithValue("@to", DateOnly.ParseExact(f.ToDate!, "yyyy-MM-dd").ToDateTime(TimeOnly.MinValue));
        p.AddWithValue("@employee", employee);
    }
}
