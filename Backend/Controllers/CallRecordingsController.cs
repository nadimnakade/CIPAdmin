using System.Data;
using System.Security.Cryptography;
using System.Text;
using CIPAdmin.Backend.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace CIPAdmin.Backend.Controllers;

public sealed class RecordingSearchRequest
{
    public string? AccessCode { get; set; }
    public int Page { get; set; } = 1;
    public int PageSize { get; set; } = 25;
}

[ApiController]
[Route("api/call-recordings")]
[Authorize(Policy = "Admin")]
public sealed class CallRecordingsController : ControllerBase
{
    private static readonly object AttemptGate = new();
    private static readonly Dictionary<int, (int Failures, DateTimeOffset Reset)> FailedAttempts = new();
    private readonly IDbContext _db;
    private readonly IConfiguration _config;
    private readonly ILogger<CallRecordingsController> _logger;

    public CallRecordingsController(IDbContext db, IConfiguration config, ILogger<CallRecordingsController> logger)
    {
        _db = db;
        _config = config;
        _logger = logger;
    }

    // POST keeps the code out of the URL and browser history. It is checked on every
    // page request, never returned to the client, and never written to a log.
    [HttpPost("search")]
    public async Task<IActionResult> Search([FromBody] RecordingSearchRequest request)
    {
        var configuredCode = _config["Recordings:AccessCode"];
        if (string.IsNullOrWhiteSpace(configuredCode) || configuredCode.Length < 12)
            return StatusCode(503, new { error = "Recording access is not configured. Contact the administrator." });

        var employeeCode = int.Parse(User.FindFirst("empCode")!.Value);
        var now = DateTimeOffset.UtcNow;
        lock (AttemptGate)
        {
            if (FailedAttempts.TryGetValue(employeeCode, out var attempt))
            {
                if (attempt.Reset <= now) FailedAttempts.Remove(employeeCode);
                else if (attempt.Failures >= 5) return TooManyAttempts(attempt.Reset - now);
            }
        }

        var supplied = request.AccessCode ?? "";
        var expectedHash = SHA256.HashData(Encoding.UTF8.GetBytes(configuredCode));
        var suppliedHash = SHA256.HashData(Encoding.UTF8.GetBytes(supplied));
        if (!CryptographicOperations.FixedTimeEquals(expectedHash, suppliedHash))
        {
            _logger.LogWarning("Invalid recording access code for employee {EmployeeCode}", employeeCode);
            lock (AttemptGate)
            {
                var current = FailedAttempts.TryGetValue(employeeCode, out var attempt) && attempt.Reset > now
                    ? attempt : (0, now.AddMinutes(15));
                var next = (current.Item1 + 1, current.Item2);
                FailedAttempts[employeeCode] = next;
                if (next.Item1 >= 5) return TooManyAttempts(next.Item2 - now);
            }
            return StatusCode(403, new { error = "Invalid access code." });
        }
        lock (AttemptGate) FailedAttempts.Remove(employeeCode);

        var page = Math.Clamp(request.Page, 1, 100000);
        var pageSize = Math.Clamp(request.PageSize, 1, 100);
        var offset = (page - 1) * pageSize;

        // REC_DATE is varchar and the old proc filters by a calendar date. Use the
        // actual timestamp so calls since this time yesterday are included.
        const string sql = @"
            DECLARE @now datetime2(7) = SYSDATETIME();
            SELECT COUNT_BIG(*) AS TotalCount
            FROM dbo.TBL_CIP_CALLER_RECORDING_INFO
            WHERE REC_CALL_DATETIME >= DATEADD(HOUR, -24, @now)
              AND REC_CALL_DATETIME <= @now;
            SELECT REC_KEY, REC_FILE_NAME, REC_CALLER, REC_CONTACT, REC_CD_KEY,
                   REC_CALL_DATETIME
            FROM dbo.TBL_CIP_CALLER_RECORDING_INFO
            WHERE REC_CALL_DATETIME >= DATEADD(HOUR, -24, @now)
              AND REC_CALL_DATETIME <= @now
            ORDER BY REC_CALL_DATETIME DESC, REC_KEY DESC
            OFFSET @offset ROWS FETCH NEXT @take ROWS ONLY;";

        var result = await _db.QuerySetAsync(sql, p =>
        {
            p.AddWithValue("@offset", offset);
            p.AddWithValue("@take", pageSize);
        }, HttpContext.RequestAborted);
        var total = Convert.ToInt64(result.Tables[0].Rows[0]["TotalCount"]);
        var table = result.Tables[1];

        var rows = table.Rows.Cast<DataRow>().Select(r => new
        {
            id = Convert.ToInt32(r["REC_KEY"]),
            fileName = r["REC_FILE_NAME"] == DBNull.Value ? "" : r["REC_FILE_NAME"].ToString(),
            caller = r["REC_CALLER"] == DBNull.Value ? "" : r["REC_CALLER"].ToString(),
            contact = r["REC_CONTACT"] == DBNull.Value ? "" : r["REC_CONTACT"].ToString(),
            leadKey = r["REC_CD_KEY"] == DBNull.Value ? (int?)null : Convert.ToInt32(r["REC_CD_KEY"]),
            calledAt = r["REC_CALL_DATETIME"] == DBNull.Value ? "" : Convert.ToDateTime(r["REC_CALL_DATETIME"]).ToString("yyyy-MM-dd HH:mm:ss")
        }).ToList();

        return Ok(new { total, page, pageSize, rows, windowHours = 24 });
    }

    private IActionResult TooManyAttempts(TimeSpan remaining)
    {
        var seconds = Math.Max(1, (int)Math.Ceiling(remaining.TotalSeconds));
        Response.Headers.RetryAfter = seconds.ToString();
        return StatusCode(429, new { error = "Too many invalid access codes. Try again later.", retryAfterSeconds = seconds });
    }
}
