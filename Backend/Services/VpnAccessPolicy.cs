using System.Net;

namespace CIPAdmin.Backend.Services;

public sealed class VpnAccessOptions
{
    public const string SectionName = "NetworkAccess";
    // Fail closed if the section is absent. Production can be opened only by
    // explicitly setting NetworkAccess:EnforceVpnOnly to false.
    public bool EnforceVpnOnly { get; set; } = true;
    public List<string> AllowedCidrs { get; set; } = new();
}

/// <summary>
/// Compiled IP allowlist used by the VPN-only middleware. CIDRs are parsed once at
/// startup; an enabled allowlist without ranges prevents the API from starting.
/// </summary>
public sealed class VpnAccessPolicy
{
    private readonly (byte[] Network, int PrefixLength)[] _networks;

    public bool Enforced { get; }

    public VpnAccessPolicy(IConfiguration configuration)
    {
        var options = configuration.GetSection(VpnAccessOptions.SectionName).Get<VpnAccessOptions>() ?? new();
        Enforced = options.EnforceVpnOnly;

        var parsed = new List<(byte[] Network, int PrefixLength)>();
        foreach (var cidr in options.AllowedCidrs.Where(x => !string.IsNullOrWhiteSpace(x)))
        {
            if (!TryParseCidr(cidr, out var network))
                throw new InvalidOperationException($"NetworkAccess:AllowedCidrs contains invalid CIDR '{cidr}'.");
            parsed.Add(network);
        }

        if (Enforced && parsed.Count == 0)
            throw new InvalidOperationException(
                "VPN-only access is enabled but NetworkAccess:AllowedCidrs is empty. " +
                "Configure the VPN address range (for example 10.40.0.0/16) before starting the API.");

        _networks = parsed.ToArray();
    }

    public bool IsAllowed(IPAddress? address)
    {
        if (!Enforced) return true;
        if (address is null) return false;

        var bytes = Normalize(address).GetAddressBytes();
        return _networks.Any(network => Contains(network, bytes));
    }

    internal static bool TryParseCidr(string value, out (byte[] Network, int PrefixLength) network)
    {
        network = default;
        var parts = value.Trim().Split('/', 2, StringSplitOptions.TrimEntries);
        if (!IPAddress.TryParse(parts[0], out var address)) return false;
        address = Normalize(address);

        var maxPrefix = address.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork ? 32 : 128;
        var prefix = maxPrefix;
        if (parts.Length == 2 && (!int.TryParse(parts[1], out prefix) || prefix < 0 || prefix > maxPrefix))
            return false;

        var bytes = address.GetAddressBytes();
        MaskHostBits(bytes, prefix);
        network = (bytes, prefix);
        return true;
    }

    private static bool Contains((byte[] Network, int PrefixLength) network, byte[] address)
    {
        if (network.Network.Length != address.Length) return false;
        var wholeBytes = network.PrefixLength / 8;
        var remainingBits = network.PrefixLength % 8;

        for (var i = 0; i < wholeBytes; i++)
            if (network.Network[i] != address[i]) return false;

        if (remainingBits == 0) return true;
        var mask = (byte)(0xff << (8 - remainingBits));
        return (network.Network[wholeBytes] & mask) == (address[wholeBytes] & mask);
    }

    private static void MaskHostBits(byte[] bytes, int prefix)
    {
        var wholeBytes = prefix / 8;
        var remainingBits = prefix % 8;
        if (wholeBytes < bytes.Length && remainingBits > 0)
            bytes[wholeBytes] &= (byte)(0xff << (8 - remainingBits));
        for (var i = wholeBytes + (remainingBits > 0 ? 1 : 0); i < bytes.Length; i++)
            bytes[i] = 0;
    }

    private static IPAddress Normalize(IPAddress address)
        => address.IsIPv4MappedToIPv6 ? address.MapToIPv4() : address;
}
