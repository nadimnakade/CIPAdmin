using System.Data;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using CIPAdmin.Backend.Services;
using Microsoft.AspNetCore.RateLimiting;

namespace CIPAdmin.Backend.Controllers;

public class GenericReportDefDto
{
    public int Value { get; set; }
    public string Key { get; set; } = "";
    public string Text { get; set; } = "";
    public List<GenericReportParameterDto> Parameters { get; set; } = new();
}

public class GenericReportParameterDto
{
    public string Name { get; set; } = "";
    public string Label { get; set; } = "";
    public string Type { get; set; } = "text";
    public bool Required { get; set; }
    public string? DefaultValue { get; set; }
    public List<GenericReportOptionDto> Options { get; set; } = new();
}

public class GenericReportOptionDto
{
    public string Value { get; set; } = "";
    public string Text { get; set; } = "";
}

public class GenericReportRunRequest
{
    public string? ReportKey { get; set; }
    public int ReportType { get; set; }
    public int Month { get; set; } = -1;
    public int Year { get; set; } = 0;
    public Dictionary<string, string?>? Parameters { get; set; } = new(StringComparer.OrdinalIgnoreCase);
}

public class GenericReportResultDto
{
    public List<string[]> Rows { get; set; } = new();   // row[0] = header
    public int TotalRows => Math.Max(0, Rows.Count - 1);
    public int ReportType { get; set; }
    public string ReportName { get; set; } = "";
    public int Month { get; set; }
    public int Year { get; set; }
    public TimeSpan Elapsed { get; set; }
}

/// <summary>
/// Generic report module (port of CIPPortal GenericReportController):
/// runs USP_GENERIC_REPORT for a selected report type / month / year and
/// lets the user preview the grid or export it to Excel.
/// </summary>
[ApiController]
[Route("api/generic-reports")]
[Authorize]
public class GenericReportController : ControllerBase
{
    private readonly IDbContext _db;
    private readonly ILogger<GenericReportController> _logger;

    public GenericReportController(IDbContext db, ILogger<GenericReportController> logger)
    {
        _db = db; _logger = logger;
    }

    /// <summary>Report type dropdown — served from USP_CIP_FILL_DROPDOWN ('GenericReport').</summary>
    [HttpGet("types")]
    public async Task<ActionResult<List<GenericReportDefDto>>> Types()
    {
        var dt = await _db.QueryAsync(
            "EXEC dbo.USP_CIP_FILL_DROPDOWN @Action = 'GenericReport', @PARAM = 0");

        var list = new List<GenericReportDefDto>();
        foreach (DataRow r in dt.Rows)
        {
            if (!int.TryParse(r[0].ToString(), out var value)) continue;
            var text = r[1].ToString() ?? "";
            if (value == 0) continue; // drop the "---Select---" row
            list.Add(new GenericReportDefDto { Value = value, Key = $"generic:{value}", Text = text });
        }
        list.Add(DialerOneMinuteDefinition());
        return Ok(list);
    }

    /// <summary>
    /// Run a report. Returns the raw column headers + rows so the UI can render any shape.
    /// Month/Year are ignored by most report SPs but forwarded as in the legacy module.
    /// </summary>
    [HttpPost("run")]
    [EnableRateLimiting("expensive")]
    public async Task<ActionResult<GenericReportResultDto>> Run([FromBody] GenericReportRunRequest request)
    {
        var empCode = GetEmpCode();
        var sw = System.Diagnostics.Stopwatch.StartNew();

        try
        {
            var (ds, reportName) = await RunReportAsync(request, empCode);

            var result = new GenericReportResultDto
            {
                ReportType = request.ReportType,
                ReportName = reportName,
                Month = request.Month,
                Year = request.Year == 0 ? DateTime.Now.Year : request.Year
            };

            var table = ds.Tables.Count > 0 ? ds.Tables[0] : null;
            if (table != null)
            {
                result.Rows.Add(table.Columns.Cast<DataColumn>().Select(c => c.ColumnName).ToArray());
                foreach (DataRow r in table.Rows)
                    result.Rows.Add(r.ItemArray.Select(v => v == DBNull.Value ? "" : v?.ToString() ?? "").ToArray());
            }

            sw.Stop();
            result.Elapsed = sw.Elapsed;
            _logger.LogInformation("Generic report {Type} for user {User} returned {Rows} rows in {Ms} ms",
                request.ReportType, empCode, result.TotalRows, sw.ElapsedMilliseconds);

            return Ok(result);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Generic report {Type} failed for user {User}", request.ReportType, empCode);
            return StatusCode(500, new { error = "Report failed: " + ex.Message });
        }
    }

    /// <summary>Export the current run to a real .xlsx file (OpenXML, no Interop).</summary>
    [HttpPost("export")]
    [EnableRateLimiting("expensive")]
    public async Task<IActionResult> Export([FromBody] GenericReportRunRequest request)
    {
        var empCode = GetEmpCode();
        try
        {
            var (ds, reportName) = await RunReportAsync(request, empCode);

            var table = ds.Tables.Count > 0 ? ds.Tables[0] : null;
            if (table == null || table.Rows.Count == 0)
                return NotFound(new { error = "No data to export for this report." });

            var bytes = ExcelExporter.BuildXlsx(table,
                sheetName: SanitizeSheetName(reportName),
                headerStyle: true);

            var safeName = string.Concat(reportName.Select(c => char.IsLetterOrDigit(c) ? c : '_')).Trim('_');
            var fileName = $"{(string.IsNullOrEmpty(safeName) ? "Report" : safeName)}_{DateTime.Now:yyyyMMdd_HHmmss}.xlsx";
            return File(bytes,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                fileName);
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { error = ex.Message });
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Generic report export {Type} failed for user {User}", request.ReportType, empCode);
            return StatusCode(500, new { error = "Export failed: " + ex.Message });
        }
    }

    private async Task<(DataSet Data, string ReportName)> RunReportAsync(GenericReportRunRequest request, int empCode)
    {
        var key = string.IsNullOrWhiteSpace(request.ReportKey)
            ? $"generic:{request.ReportType}"
            : request.ReportKey.Trim().ToLowerInvariant();

        if (key == "dialer-1min")
        {
            var range = Parameter(request, "rangeType", "1M").ToUpperInvariant();
            if (range is not ("1M" or "3M" or "6M" or "1Y"))
                throw new ArgumentException("Range must be one of 1M, 3M, 6M or 1Y.");

            var location = Parameter(request, "locationName", "").Trim();
            if (location.Length > 50)
                throw new ArgumentException("Location must be 50 characters or fewer.");

            var data = await _db.QuerySetAsync(
                "EXEC dbo.USP_GET_DIALER_1MIN_DATA @USER_KEY = @key, @RangeType = @range, @LocationName = @location",
                p =>
                {
                    p.Add("@key", SqlDbType.Int).Value = empCode;
                    p.Add("@range", SqlDbType.VarChar, 20).Value = range;
                    p.Add("@location", SqlDbType.VarChar, 50).Value = string.IsNullOrEmpty(location) ? DBNull.Value : location;
                }, commandTimeout: 180);
            return (data, "Dialer Calls Over 1 Minute");
        }

        if (!key.StartsWith("generic:", StringComparison.Ordinal) || request.ReportType <= 0)
            throw new ArgumentException("Unknown report type.");

        var generic = await _db.QuerySetAsync(
            "EXEC dbo.USP_GENERIC_REPORT @Type = @type, @Month = @month, @Year = @year, @UserKey = @key",
            p =>
            {
                p.AddWithValue("@type", request.ReportType.ToString());
                p.AddWithValue("@month", request.Month);
                p.AddWithValue("@year", request.Year == 0 ? DateTime.Now.Year : request.Year);
                p.AddWithValue("@key", empCode);
            }, commandTimeout: 180);
        return (generic, $"Report {request.ReportType}");
    }

    private static string Parameter(GenericReportRunRequest request, string name, string fallback)
        => request.Parameters != null && request.Parameters.TryGetValue(name, out var value) && value != null ? value : fallback;

    private static GenericReportDefDto DialerOneMinuteDefinition() => new()
    {
        Value = -1001,
        Key = "dialer-1min",
        Text = "Dialer Calls Over 1 Minute",
        Parameters =
        {
            new GenericReportParameterDto
            {
                Name = "rangeType", Label = "Range", Type = "select", Required = true, DefaultValue = "1M",
                Options =
                {
                    new GenericReportOptionDto { Value = "1M", Text = "Last 1 month" },
                    new GenericReportOptionDto { Value = "3M", Text = "Last 3 months" },
                    new GenericReportOptionDto { Value = "6M", Text = "Last 6 months" },
                    new GenericReportOptionDto { Value = "1Y", Text = "Last 1 year" }
                }
            },
            new GenericReportParameterDto
            {
                Name = "locationName", Label = "Location", Type = "text", Required = false
            }
        }
    };

    private static string SanitizeSheetName(string s)
    {
        foreach (var c in new[] { ':', '\\', '/', '?', '*', '[', ']' }) s = s.Replace(c, '_');
        return s.Length > 31 ? s[..31] : s;
    }

    private int GetEmpCode()
    {
        var v = User.FindFirst("empCode")?.Value;
        return int.TryParse(v, out var code) ? code : 0;
    }
}
