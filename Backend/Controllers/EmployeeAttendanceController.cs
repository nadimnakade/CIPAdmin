using System.Data;
using System.Security.Cryptography;
using System.Text;
using CIPAdmin.Backend.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace CIPAdmin.Backend.Controllers;

[ApiController, Route("api/employee-attendance"), Authorize]
public class EmployeeAttendanceController : ControllerBase
{
    private readonly IDbContext _db;
    public EmployeeAttendanceController(IDbContext db) => _db = db;
    private int EmpCode => int.Parse(User.FindFirst("empCode")!.Value);

    [HttpGet("today")]
    public async Task<IActionResult> Today()
    {
        var dt = await _db.QueryAsync(@"SELECT
          (SELECT TOP 1 LTRIM(RTRIM(l.LOC_NAME)) FROM dbo.TBL_CIP_EMPLOYEE_MASTER e LEFT JOIN dbo.TBL_CIP_LOCATION_MASTER l ON l.LOC_ID=e.LOCATION_ID WHERE e.EMP_CODE=@e) OFFICE_NAME,
          MIN(a.EAM_CREATED_ON) PUNCH_IN, CASE WHEN COUNT(a.EAM_CREATED_ON)>1 THEN MAX(a.EAM_CREATED_ON) END PUNCH_OUT,
          (SELECT TOP 1 STATUS FROM dbo.TBL_CIP_BIOMETRIC_ENROLLMENT WHERE EMP_CODE=@e) ENROLLMENT_STATUS
        FROM dbo.TBL_CIP_ATTENDANCE_MASTER a WHERE a.EAM_EMP_CODE=@e AND CAST(a.EAM_CREATED_ON AS date)=CAST(GETDATE() AS date)", p=>p.AddWithValue("@e",EmpCode));
        var r=dt.Rows[0]; var pin=r["PUNCH_IN"] as DateTime?; var pout=r["PUNCH_OUT"] as DateTime?;
        var status=(r["ENROLLMENT_STATUS"]?.ToString() ?? "NOT_REGISTERED").ToLowerInvariant();
        return Ok(new { officeName=r["OFFICE_NAME"]?.ToString() ?? "", punchInTime=pin?.ToString("HH:mm"), punchOutTime=pout?.ToString("HH:mm"), enrollmentStatus=status, canPunch=status=="approved" && pout is null, nextAction=pout is not null?"complete":pin is not null?"out":"in", blockReason=status=="approved"?null:"Approved face registration is required." });
    }

    [HttpGet("history")]
    public async Task<IActionResult> History([FromQuery]int take=30)
    {
        take=Math.Clamp(take,1,90);
        var dt=await _db.QueryAsync(@"SELECT TOP (@take) CAST(a.EAM_CREATED_ON AS date) ATT_DATE, MIN(a.EAM_CREATED_ON) PUNCH_IN, CASE WHEN COUNT(*)>1 THEN MAX(a.EAM_CREATED_ON) END PUNCH_OUT,
          ISNULL((SELECT TOP 1 LTRIM(RTRIM(l.LOC_NAME)) FROM dbo.TBL_CIP_EMPLOYEE_MASTER e LEFT JOIN dbo.TBL_CIP_LOCATION_MASTER l ON l.LOC_ID=e.LOCATION_ID WHERE e.EMP_CODE=@e),'') OFFICE_NAME
          FROM dbo.TBL_CIP_ATTENDANCE_MASTER a WHERE a.EAM_EMP_CODE=@e GROUP BY CAST(a.EAM_CREATED_ON AS date) ORDER BY ATT_DATE DESC",p=>{p.AddWithValue("@e",EmpCode);p.AddWithValue("@take",take);});
        return Ok(dt.Rows.Cast<DataRow>().Select(r=>new { id=$"{EmpCode}-{((DateTime)r["ATT_DATE"]):yyyyMMdd}", date=((DateTime)r["ATT_DATE"]).ToString("yyyy-MM-dd"), punchIn=((DateTime)r["PUNCH_IN"]).ToString("HH:mm"), punchOut=r["PUNCH_OUT"]==DBNull.Value?null:((DateTime)r["PUNCH_OUT"]).ToString("HH:mm"), officeName=r["OFFICE_NAME"].ToString() }));
    }

    public record AttemptRequest(string QrPayload,double Latitude,double Longitude,double AccuracyMeters);
    [HttpPost("attempts")]
    public async Task<IActionResult> CreateAttempt([FromBody]AttemptRequest body)
    {
        if(string.IsNullOrWhiteSpace(body.QrPayload)||body.Latitude is < -90 or > 90||body.Longitude is < -180 or > 180||body.AccuracyMeters is <=0 or >50)
            return UnprocessableEntity(new { error=new { code="INVALID_EVIDENCE",message="A valid QR and GPS fix with accuracy of 50 metres or better is required." }});
        var hash=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(body.QrPayload.Trim())));
        var dt=await _db.QueryAsync(@"SELECT TOP 1 o.OFFICE_ID,o.OFFICE_NAME,o.LATITUDE,o.LONGITUDE,o.ALLOWED_RADIUS_METERS FROM dbo.TBL_CIP_ATTENDANCE_OFFICE o INNER JOIN dbo.TBL_CIP_EMPLOYEE_MASTER e ON e.LOCATION_ID=o.LOCATION_ID WHERE e.EMP_CODE=@e AND o.QR_SHA256=@h AND o.IS_ACTIVE=1",p=>{p.AddWithValue("@e",EmpCode);p.AddWithValue("@h",hash);});
        if(dt.Rows.Count==0)return UnprocessableEntity(new { error=new { code="INVALID_OFFICE_QR",message="This QR code is not valid for your assigned office." }});
        var r=dt.Rows[0]; var distance=Distance(body.Latitude,body.Longitude,Convert.ToDouble(r["LATITUDE"]),Convert.ToDouble(r["LONGITUDE"])); var allowed=Convert.ToDouble(r["ALLOWED_RADIUS_METERS"]);
        if(distance>allowed)return UnprocessableEntity(new { error=new { code="OUTSIDE_GEOFENCE",message=$"You are {Math.Round(distance)} metres from the office; the allowed radius is {Math.Round(allowed)} metres." }});
        var id=Guid.NewGuid(); var expires=DateTime.UtcNow.AddMinutes(3);
        await _db.ExecuteAsync(@"INSERT dbo.TBL_CIP_ATTENDANCE_ATTEMPT(ATTEMPT_ID,EMP_CODE,OFFICE_ID,LATITUDE,LONGITUDE,ACCURACY_METERS,DISTANCE_METERS,EXPIRES_AT,STATE) VALUES(@id,@e,@o,@lat,@lon,@acc,@dist,@exp,'QR_VALIDATED')",p=>{p.AddWithValue("@id",id);p.AddWithValue("@e",EmpCode);p.AddWithValue("@o",r["OFFICE_ID"]);p.AddWithValue("@lat",body.Latitude);p.AddWithValue("@lon",body.Longitude);p.AddWithValue("@acc",body.AccuracyMeters);p.AddWithValue("@dist",distance);p.AddWithValue("@exp",expires);});
        return Ok(new { attemptId=id,officeName=r["OFFICE_NAME"].ToString(),distanceMeters=Math.Round(distance,1),expiresAt=expires });
    }
    private static double Distance(double a,double b,double c,double d){const double R=6371000;double x=(c-a)*Math.PI/180,y=(d-b)*Math.PI/180;double h=Math.Sin(x/2)*Math.Sin(x/2)+Math.Cos(a*Math.PI/180)*Math.Cos(c*Math.PI/180)*Math.Sin(y/2)*Math.Sin(y/2);return R*2*Math.Atan2(Math.Sqrt(h),Math.Sqrt(1-h));}

    [HttpPost("punch")]
    public IActionResult Punch() => StatusCode(503,new { error=new { code="BIOMETRIC_PROVIDER_NOT_CONFIGURED",message="Attendance punching is unavailable until the approved face and liveness provider is configured." }});
}
