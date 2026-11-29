import Foundation
import Network
import dnssd
import os
import KhaytCore

/// Finding a printer on the workshop network, so nobody types an IP address.
///
/// ── WHY BONJOUR AND NOT OUR OWN MULTICAST ─────────────────────────────────
///
/// Khayt has a dependency-free mDNS codec in `lib/mdns.js`, and the Electron app
/// uses it with a socket of its own. This app deliberately does not.
///
/// Local network privacy on macOS fails CLOSED on an IPC timing bug that Apple's
/// DTS has described in detail: multicast stops working after a reboot, the
/// denial is cached until the Mac restarts or somebody toggles the switch in
/// System Settings, and several copies of one app on a machine make it more
/// likely — which is the ordinary state of a Mac that builds this app. It is
/// fixed in macOS 26.5. This app's floor is 26.0, so shipping a raw multicast
/// socket would mean shipping a feature that silently stops for some shops and
/// cannot be diagnosed from inside the app.
///
/// `NWBrowser` asks `mDNSResponder` instead. That daemon already holds the
/// multicast group; the app only asks it what it has seen.
///
/// WHAT IS STILL SHARED IS THE PART THAT MATTERS. Deciding that a
/// `_moonraker._tcp` instance is a Klipper printer Khayt can talk to, which
/// catalog entry it is, and what to pre-select — that is
/// `lib/printer-discovery.js`, and this hands it the same PTR/SRV/TXT/A records
/// the codec would have produced.
@MainActor
final class PrinterFinder {

    /// One browser per service type, held while a scan runs.
    private var browsers: [NWBrowser] = []
    private var seen: [String: Found] = [:]

    private struct Found {
        let instance: String
        let service: String
        var host: String?
        var port: Int?
        var txt: [String: String]
    }

    /// Look for printers, for as long as the caller allows.
    ///
    /// Owner-initiated and time-boxed — never on a timer. A scan that runs in
    /// the background is a scan nobody consented to, and this one asks the
    /// system for permission the first time it runs.
    func find(for seconds: Double = 4, engine: KhaytEngine) async -> [KhaytEngine.FoundPrinter] {
        seen = [:]
        defer { stop() }

        // One browser per service type. Starting them is not async — a browser
        // reports through a handler — so there is nothing here to run in
        // parallel, and a task group only confused the isolation checker.
        for service in (try? await engine.discoveryServices()) ?? [] { browse(service) }
        try? await Task.sleep(for: .seconds(seconds))
        stop()

        // Resolving is a separate step: a browser reports that something EXISTS,
        // and its address has to be asked for.
        await resolveAll()
        return (try? await engine.printersFrom(records: records())) ?? []
    }

    private func browse(_ service: String) {
        // `_moonraker._tcp.local` in the shared list; NWBrowser wants the type
        // and the domain apart.
        let type = service.replacingOccurrences(of: ".local", with: "")
        let parameters = NWParameters()
        parameters.includePeerToPeer = false
        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: type, domain: "local."),
                                using: parameters)
        browser.browseResultsChangedHandler = { [weak self] results, _ in
            Task { @MainActor in self?.note(results, service: service) }
        }
        browser.start(queue: .main)
        browsers.append(browser)
    }

    private func note(_ results: Set<NWBrowser.Result>, service: String) {
        for result in results {
            guard case .service(let name, _, _, _) = result.endpoint else { continue }
            var txt: [String: String] = [:]
            if case .bonjour(let record) = result.metadata {
                // `dictionary` is already [String: String] on this platform;
                // an entry with no value is a flag, not a pair.
                for (key, value) in record.dictionary { txt[key] = value }
            }
            // The instance name in the shape `printer-discovery.js` expects.
            let instance = "\(name).\(service)"
            seen[instance] = Found(instance: instance, service: service,
                                   host: seen[instance]?.host, port: seen[instance]?.port,
                                   txt: txt)
        }
    }

    /// Ask for each instance's address.
    ///
    /// A Bonjour browse says a service is THERE; the address comes from
    /// resolving it (DNS-SD, then the system resolver: no connection).
    private func resolveAll() async {
        await withTaskGroup(of: (String, String?, Int?).self) { group in
            for (key, found) in seen {
                group.addTask {
                    let type = found.service.replacingOccurrences(of: ".local", with: "")
                    let name = String(found.instance.dropLast(found.service.count + 1))
                    let (host, port) = await Self.resolve(name: name, type: type)
                    return (key, host, port)
                }
            }
            for await (key, host, port) in group {
                seen[key]?.host = host
                seen[key]?.port = port
            }
        }
    }

    /// The service's address and port, WITHOUT connecting to it.
    ///
    /// It used to open a TCP connection to the service and read the address
    /// off the socket. A Snapmaker U1 advertises `_snapmaker._tcp` on its MQTT
    /// port, 1884, so every search opened a socket to each U1's MQTT broker —
    /// nothing was sent, but it was a connection Khayt had no reason to make
    /// (Nov 27 run). Now: DNS-SD says which host and port the service is on,
    /// and the system resolver says the host's address. Neither touches the
    /// printer beyond the multicast question every Bonjour lookup asks.
    private nonisolated static func resolve(name: String, type: String) async -> (String?, Int?) {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                guard let (target, port) = serviceTarget(name: name, type: type, within: 3) else {
                    continuation.resume(returning: (nil, nil)); return
                }
                continuation.resume(returning: (ipv4(of: target), port))
            }
        }
    }

    /// DNS-SD's answer for one instance: its host name and port.
    private nonisolated static func serviceTarget(name: String, type: String,
                                                  within seconds: Double) -> (String, Int)? {
        final class Answer: @unchecked Sendable { var target: String?; var port: Int? }
        let answer = Answer()
        var ref: DNSServiceRef?
        let made = DNSServiceResolve(&ref, 0, 0, name, type, "local.", { _, _, _, code, _, host, port, _, _, context in
            guard code == DNSServiceErrorType(kDNSServiceErr_NoError), let host, let context else { return }
            let answer = Unmanaged<Answer>.fromOpaque(context).takeUnretainedValue()
            answer.target = String(cString: host)
            answer.port = Int(UInt16(bigEndian: port))
        }, Unmanaged.passUnretained(answer).toOpaque())
        guard made == DNSServiceErrorType(kDNSServiceErr_NoError), let ref else { return nil }
        defer { DNSServiceRefDeallocate(ref) }
        let fd = DNSServiceRefSockFD(ref)
        let deadline = Date().addingTimeInterval(seconds)
        while answer.target == nil {
            let left = deadline.timeIntervalSinceNow
            guard left > 0 else { break }
            var poller = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            guard poll(&poller, 1, Int32(left * 1000)) > 0 else { break }
            guard DNSServiceProcessResult(ref) == DNSServiceErrorType(kDNSServiceErr_NoError) else { break }
        }
        guard let target = answer.target, let port = answer.port else { return nil }
        return (target, port)
    }

    /// The host's IPv4 address, from the system resolver (mDNS for `.local`).
    /// IPv4 because the shared rule and the LAN guard both read one.
    private nonisolated static func ipv4(of host: String) -> String? {
        var hints = addrinfo()
        hints.ai_family = AF_INET
        hints.ai_socktype = SOCK_STREAM
        var list: UnsafeMutablePointer<addrinfo>?
        guard getaddrinfo(host, nil, &hints, &list) == 0, let first = list else { return nil }
        defer { freeaddrinfo(first) }
        guard let address = first.pointee.ai_addr else { return nil }
        var text = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
        let ok = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { sin -> Bool in
            var addr = sin.pointee.sin_addr
            return inet_ntop(AF_INET, &addr, &text, socklen_t(INET_ADDRSTRLEN)) != nil
        }
        return ok ? String(cString: text) : nil
    }

    /// What the system found, in the record shape the shared rule reads.
    ///
    /// PTR, SRV, TXT and A — exactly what `collectDevices` stitches together
    /// when the Electron app decodes real datagrams.
    private func records() -> [JSONValue] {
        var out: [JSONValue] = []
        for found in seen.values {
            guard let host = found.host, !host.isEmpty else { continue }
            let target = found.instance + ".target"
            out.append(.object(["name": .string(found.service), "type": .number(12),
                                "ptr": .string(found.instance)]))
            out.append(.object(["name": .string(found.instance), "type": .number(33),
                                "srv": .object(["port": .number(Double(found.port ?? 0)),
                                                "target": .string(target)])]))
            out.append(.object(["name": .string(found.instance), "type": .number(16),
                                "txt": .object(found.txt.mapValues { .string($0) })]))
            out.append(.object(["name": .string(target), "type": .number(1),
                                "a": .string(host)]))
        }
        return out
    }

    private func stop() {
        for browser in browsers { browser.cancel() }
        browsers = []
    }
}
