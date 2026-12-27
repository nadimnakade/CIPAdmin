using CIPAdmin.Backend.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace CIPAdmin.Backend.Controllers;
[ApiController,Route("api/biometrics"),Authorize]
public class BiometricsController:ControllerBase
{
    private readonly IDbContext _db; public BiometricsController(IDbContext db)=>_db=db;
    private int EmpCode=>int.Parse(User.FindFirst("empCode")!.Value);
    [HttpGet("enrollment")]
    public async Task<IActionResult> Status(){var v=await _db.ScalarAsync("SELECT TOP 1 STATUS FROM dbo.TBL_CIP_BIOMETRIC_ENROLLMENT WHERE EMP_CODE=@e",p=>p.AddWithValue("@e",EmpCode));return Ok(new { status=(v?.ToString()??"NOT_REGISTERED").ToLowerInvariant() });}
    [HttpPost("enrollment"),RequestSizeLimit(2_500_000)] public IActionResult Enroll()=>Unavailable();
    [HttpPost("verifications"),RequestSizeLimit(2_500_000)] public IActionResult Verify()=>Unavailable();
    private ObjectResult Unavailable()=>StatusCode(503,new { error=new { code="BIOMETRIC_PROVIDER_NOT_CONFIGURED",message="The approved face matching and liveness provider is not configured." }});
}
