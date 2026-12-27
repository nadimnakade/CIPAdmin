#!/usr/bin/env python3
"""Release gate for controls that must never silently disappear."""
from pathlib import Path
import json
import re
import sys

root = Path(__file__).resolve().parents[2]
failures: list[str] = []

def require(path: str, needle: str, label: str) -> None:
    text = (root / path).read_text(encoding="utf-8")
    if needle not in text:
        failures.append(f"{label}: missing {needle!r} in {path}")

require("Backend/Program.cs", "AddRateLimiter", "rate limiting registration")
require("Backend/Program.cs", "UseRateLimiter", "rate limiting middleware")
require("Backend/Program.cs", "Status429TooManyRequests", "429 response")
require("Backend/Program.cs", "VpnAccessPolicy", "VPN middleware")
require("Backend/Controllers/AuthController.cs", 'EnableRateLimiting("authentication")', "auth throttle")
for controller in ("BsaController.cs", "OcrController.cs", "CibilController.cs", "GenericReportController.cs"):
    require(f"Backend/Controllers/{controller}", 'EnableRateLimiting("expensive")', f"expensive throttle ({controller})")

production = json.loads((root / "Backend/appsettings.Production.json").read_text(encoding="utf-8"))
network = production.get("NetworkAccess", {})
if network.get("EnforceVpnOnly") is not True:
    failures.append("Production must set NetworkAccess:EnforceVpnOnly=true")

# Direct interpolation of request DTOs or free-form query values into a SQL command is
# forbidden. Dynamic SQL that remains in the codebase is built from fixed switches,
# generated parameter names, numeric claims, or GUID temp-table identifiers.
danger = re.compile(
    r"(?:SqlCommand|QueryAsync|QuerySetAsync|ExecuteAsync|ScalarAsync)\s*\([^;]{0,1200}"
    r"\{\s*(?:request\.|req\.|search\b|status\b|sortBy\b|sortDir\b|ticket\b|location\b)",
    re.IGNORECASE | re.DOTALL,
)
for path in (root / "Backend").rglob("*.cs"):
    if any(part in {"bin", "obj", "publish"} for part in path.parts):
        continue
    text = path.read_text(encoding="utf-8")
    if danger.search(text):
        failures.append(f"possible user-controlled SQL interpolation in {path.relative_to(root)}")

if failures:
    print("Security hardening gate: FAILED")
    for failure in failures:
        print("  FAIL", failure)
    sys.exit(1)

print("Security hardening gate: PASS")
print("  VPN fail-closed configuration present")
print("  global/auth/expensive-operation rate limits present")
print("  no direct request-value SQL interpolation detected")
