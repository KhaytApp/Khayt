import Foundation
import Testing
import KhaytCore
import Network
@testable import KhaytApp

/// One connection, several requests: the Mac's LAN server answered every
/// request with `Connection: close`, so a phone paid a TCP handshake per
/// request (ISSUES-DRAFT item 15). Electron's Node server keeps connections
/// open by default; this now does too, for an ordinary HTTP/1.1 request.
struct LanKeepAliveTests {

    @Test("HTTP/1.1 stays open unless the client says close; 1.0 never does")
    func wants() {
        #expect(LanServer.wantsKeepAlive(version: "HTTP/1.1", connection: nil))
        #expect(LanServer.wantsKeepAlive(version: "HTTP/1.1", connection: "keep-alive"))
        #expect(!LanServer.wantsKeepAlive(version: "HTTP/1.1", connection: "close"))
        #expect(!LanServer.wantsKeepAlive(version: "HTTP/1.1", connection: "Upgrade, Close"))
        #expect(!LanServer.wantsKeepAlive(version: "HTTP/1.0", connection: "keep-alive"))
        #expect(!LanServer.wantsKeepAlive(version: "", connection: nil))
    }

    @Test("the answer says which: keep-alive with its limits, or close")
    func headers() {
        let open = LanServer.connectionHeaders(["Content-Type": "text/plain"], keepAlive: true)
        #expect(open["Connection"] == "keep-alive")
        #expect(open["Keep-Alive"] == "timeout=\(Int(LanServer.keepAliveIdle)), max=\(LanServer.keepAliveMax)")
        #expect(open["Content-Type"] == "text/plain")
        let shut = LanServer.connectionHeaders(["Keep-Alive": "x"], keepAlive: false)
        #expect(shut["Connection"] == "close")
        #expect(shut["Keep-Alive"] == nil)
    }

    @Test("an upload, a large body, or the hundredth request closes after its answer")
    func closes() {
        var r = LanServer.Request(method: "GET", path: "/", query: [:], headers: [:], body: Data(), remote: "?")
        r.persistent = true
        #expect(LanServer.staysOpen(r, served: 1, slotHeld: false))
        #expect(!LanServer.staysOpen(r, served: LanServer.keepAliveMax, slotHeld: false))
        #expect(!LanServer.staysOpen(r, served: 1, slotHeld: true))
        var file = r; file.bodyFile = URL(fileURLWithPath: "/tmp/x")
        #expect(!LanServer.staysOpen(file, served: 1, slotHeld: false))
        var once = r; once.persistent = false
        #expect(!LanServer.staysOpen(once, served: 1, slotHeld: false))
    }

    /// One socket: request, answer, request, answer, then "close" and the
    /// server hangs up.
    @Test("two requests on one connection are both answered, and close closes it")
    @MainActor func onTheWire() async throws {
        let bench = try await LanServerTests.Bench()
        defer { bench.stop() }
        let port = bench.port
        let results = await offPool { Self.exchange(port: port) }
        #expect(results.count == 3, Comment(rawValue: "\(results)"))
        guard results.count == 3 else { return }
        #expect(results[0].status == 200 && results[0].connection == "keep-alive")
        #expect(results[1].status == 200 && results[1].connection == "keep-alive",
                "the second request was answered on the SAME connection")
        #expect(results[2].status == 200 && results[2].connection == "close")
        #expect(results[2].closedAfter, "the server hung up after the answer to Connection: close")
    }

    /// Idle keep-alive connections at the caps give way to a new request.
    @Test("a full house of idle connections from one address still lets the next request in")
    @MainActor func idleGivesWay() async throws {
        // Idle for minutes on THIS server: with the app's five seconds, a slow
        // runner let the first sockets go before the last was open (#2824's
        // CI: 11 of 16), and the 17th then walked in without anything giving
        // way — a pass that tested nothing.
        let bench = try await LanServerTests.Bench(keepAliveIdle: 300)
        defer { bench.stop() }
        let port = bench.port
        let cap = LanServer.maxConnectionsPerAddress
        // `cap` sockets, each asks once and then sits idle, kept alive.
        let (held, why) = await offPool { Self.idleSockets(port: port, count: cap) }
        defer { for fd in held { close(fd) } }
        #expect(held.count == cap, Comment(rawValue: "every one was answered and kept; stopped at \(held.count + 1): \(why)"))
        // The one more: served, by closing an idle one, not refused.
        let next = await offPool { Self.exchange(port: port) }
        #expect(next.first?.status == 200, Comment(rawValue: "\(next)"))
        // And it was served BECAUSE one gave way: the oldest is closed.
        let gaveWay = await offPool { held.first.map { Self.closedByServer($0) } ?? false }
        #expect(gaveWay, "the oldest idle connection was closed for the new one")
        let stillOpen = await offPool { held.dropFirst().filter { !Self.closedByServer($0, wait: 0) }.count }
        #expect(stillOpen == cap - 1, "only the one")
    }

    /// Whether the server has hung up on `fd`: a read sees end-of-file
    /// (or a reset) within `wait` seconds, rather than nothing to read.
    nonisolated static func closedByServer(_ fd: Int32, wait: Int = 30) -> Bool {
        var p = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
        guard poll(&p, 1, Int32(wait * 1000)) > 0 else { return false }
        var byte: UInt8 = 0
        return recv(fd, &byte, 1, Int32(MSG_PEEK)) <= 0
    }

    @Test("which idle connection gives way")
    func whichGivesWay() {
        func entry(_ who: String) -> LanServer.IdleConnection {
            LanServer.IdleConnection(id: ObjectIdentifier(NSObject()), who: who,
                                     connection: .init(host: "127.0.0.1", port: 1, using: .tcp))
        }
        let idle = [entry("a"), entry("b"), entry("a")]
        #expect(LanServer.idleToClose(idle, who: "a", addressOnly: true) == 0, "the oldest from the same address")
        #expect(LanServer.idleToClose(idle, who: "b", addressOnly: false) == 1)
        #expect(LanServer.idleToClose(idle, who: "c", addressOnly: true) == nil,
                "at an address's own cap, another address's idle one is not closed for it")
        #expect(LanServer.idleToClose(idle, who: "c", addressOnly: false) == 0, "at the total cap, the oldest of all")
        #expect(LanServer.idleToClose([], who: "a", addressOnly: false) == nil)
    }

    /// Pre-release review M4 (Dec 2): with the server full, a host already at
    /// its own 16 took the phones' idle slots one by one.
    @Test("a host at its own cap never takes another address's slot, even when the server is full")
    func addressCapHoldsWhenFull() {
        func entry(_ who: String) -> LanServer.IdleConnection {
            LanServer.IdleConnection(id: ObjectIdentifier(NSObject()), who: who,
                                     connection: .init(host: "127.0.0.1", port: 1, using: .tcp))
        }
        let full = LanServer.maxConnections, mine = LanServer.maxConnectionsPerAddress
        let phones = [entry("phone-1"), entry("phone-2")]
        #expect(LanServer.makeRoom(phones, who: "host", open: full, openByWho: mine) == .refuse,
                "the bypass: full server, host at its cap, only phones idle")
        #expect(LanServer.makeRoom(phones + [entry("host")], who: "host", open: full, openByWho: mine) == .close(2),
                "its own idle one may give way")
        #expect(LanServer.makeRoom(phones, who: "host", open: full - 1, openByWho: mine) == .refuse,
                "at its own cap with room on the server")
        #expect(LanServer.makeRoom(phones, who: "new", open: full, openByWho: 0) == .close(0),
                "a new address at the total cap still gets the oldest idle slot")
        #expect(LanServer.makeRoom(phones, who: "new", open: 3, openByWho: 0) == .free)
        #expect(LanServer.makeRoom([], who: "new", open: full, openByWho: 0) == .refuse)
    }

    /// Open `count` connections, one GET each, answered and left open.
    /// With why it stopped short, if it did: a failed run said only "11".
    nonisolated static func idleSockets(port: UInt16, count: Int) -> ([Int32], String) {
        var out: [Int32] = []
        let began = Date()
        for _ in 0..<count {
            let at = Date()
            func stop(_ why: String) -> ([Int32], String) {
                (out, "\(why) after \(Int(Date().timeIntervalSince(at) * 1000)) ms (\(Int(Date().timeIntervalSince(began) * 1000)) ms in all), errno \(errno)")
            }
            let fd = socket(AF_INET, SOCK_STREAM, 0)
            guard fd >= 0 else { return stop("no socket") }
            var addr = sockaddr_in()
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = port.bigEndian
            addr.sin_addr.s_addr = inet_addr("127.0.0.1")
            let ok = withUnsafePointer(to: &addr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
            }
            guard ok == 0 else { close(fd); return stop("connect failed") }
            var tv = timeval(tv_sec: Int(Self.patience), tv_usec: 0)
            setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
            let text = Data("GET /manifest.json HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".utf8)
            _ = text.withUnsafeBytes { write(fd, $0.baseAddress, text.count) }
            var got = Data()
            var buf = [UInt8](repeating: 0, count: 4096)
            // Read the whole answer: head, then Content-Length of body.
            while true {
                if let end = got.range(of: Data("\r\n\r\n".utf8)) {
                    let head = String(decoding: got[got.startIndex..<end.lowerBound], as: UTF8.self).lowercased()
                    let length = head.components(separatedBy: "\r\n")
                        .first { $0.hasPrefix("content-length:") }
                        .flatMap { Int($0.dropFirst("content-length:".count).trimmingCharacters(in: .whitespaces)) } ?? 0
                    if got.count >= end.upperBound - got.startIndex + length { break }
                }
                let n = read(fd, &buf, buf.count)
                guard n > 0 else {
                    close(fd)
                    return stop(n == 0 ? "closed by the server, \(got.count) bytes read" : "read failed, \(got.count) bytes read")
                }
                got.append(contentsOf: buf[0..<n])
            }
            let answer = String(decoding: got, as: UTF8.self)
            guard answer.lowercased().contains("connection: keep-alive") else {
                close(fd); return stop("answered without keep-alive: \(answer.prefix(200))")
            }
            out.append(fd)
        }
        return (out, "")
    }

    struct Answer: Sendable { let status: Int; let connection: String; let closedAfter: Bool }

    /// How long the test's own client waits for an answer. Not what any test
    /// proves — both are about WHICH connection answers, not how fast — but a
    /// client that gives up is a failure: 10 s did once in a full suite (Nov
    /// 30), where the server answers through a main actor every parallel suite
    /// shares. 120 s, as the other LAN test helpers wait (#2803). When a read
    /// ends early, `exchange` says whether the server hung up or nothing came.
    nonisolated static let patience: TimeInterval = 120

    nonisolated static func exchange(port: UInt16) -> [Answer] {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return [] }
        defer { close(fd) }
        var addr = sockaddr_in()
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = port.bigEndian
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        let ok = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        guard ok == 0 else { return [] }
        var tv = timeval(tv_sec: Int(Self.patience), tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        var pending = Data()
        func send(_ text: String) {
            let data = Data(text.utf8)
            _ = data.withUnsafeBytes { write(fd, $0.baseAddress, data.count) }
        }
        func readOne() -> (Int, String)? {
            var buf = [UInt8](repeating: 0, count: 4096)
            while true {
                if let end = pending.range(of: Data("\r\n\r\n".utf8)) {
                    let head = String(decoding: pending[pending.startIndex..<end.lowerBound], as: UTF8.self)
                    var length = 0, connection = "", status = 0
                    for (i, line) in head.components(separatedBy: "\r\n").enumerated() {
                        if i == 0 { status = Int(line.split(separator: " ").dropFirst().first ?? "") ?? 0; continue }
                        let parts = line.split(separator: ":", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
                        guard parts.count == 2 else { continue }
                        if parts[0].lowercased() == "content-length" { length = Int(parts[1]) ?? 0 }
                        if parts[0].lowercased() == "connection" { connection = parts[1].lowercased() }
                    }
                    let total = end.upperBound - pending.startIndex + length
                    if pending.count >= total {
                        pending = Data(pending.dropFirst(total))
                        return (status, connection)
                    }
                }
                let n = read(fd, &buf, buf.count)
                guard n > 0 else {
                    // Which it was: the server hung up (0), or nothing came in time (-1).
                    lastEnd = n == 0 ? "closed by the server" : "read failed: errno \(errno) after \(Int(-started.timeIntervalSinceNow)) s"
                    return nil
                }
                pending.append(contentsOf: buf[0..<n])
            }
        }
        var lastEnd = ""
        var started = Date()
        var out: [Answer] = []
        let get = "GET /manifest.json HTTP/1.1\r\nHost: 127.0.0.1\r\n"
        for (i, extra) in ["", "", "Connection: close\r\n"].enumerated() {
            started = Date()
            send(get + extra + "\r\n")
            guard let (status, connection) = readOne() else {
                out.append(Answer(status: -1, connection: lastEnd, closedAfter: false))
                break
            }
            var closed = false
            if i == 2 {
                var byte: UInt8 = 0
                closed = read(fd, &byte, 1) == 0
            }
            out.append(Answer(status: status, connection: connection, closedAfter: closed))
        }
        return out
    }
}
