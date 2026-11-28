import Foundation
import Testing
import KhaytCore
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

    struct Answer: Sendable { let status: Int; let connection: String; let closedAfter: Bool }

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
        var tv = timeval(tv_sec: 10, tv_usec: 0)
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
                guard n > 0 else { return nil }
                pending.append(contentsOf: buf[0..<n])
            }
        }
        var out: [Answer] = []
        let get = "GET /manifest.json HTTP/1.1\r\nHost: 127.0.0.1\r\n"
        for (i, extra) in ["", "", "Connection: close\r\n"].enumerated() {
            send(get + extra + "\r\n")
            guard let (status, connection) = readOne() else { break }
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
