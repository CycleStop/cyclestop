import Darwin
import Foundation
import RigSimCoreSwift

/// Errors thrown while starting `LocalHttpControlServer`.
public enum LocalHttpServerError: Error, LocalizedError, Sendable {
    case socketCreationFailed(errnoCode: Int32)
    case bindFailed(port: UInt16, errnoCode: Int32)
    case listenFailed(errnoCode: Int32)
    case socknameFailed(errnoCode: Int32)

    public var errorDescription: String? {
        switch self {
        case .socketCreationFailed(let code):
            return "failed to create HTTP socket (errno=\(code))"
        case .bindFailed(let port, let code):
            return "failed to bind 127.0.0.1:\(port) (errno=\(code))"
        case .listenFailed(let code):
            return "failed to listen on loopback HTTP socket (errno=\(code))"
        case .socknameFailed(let code):
            return "failed to inspect bound loopback HTTP port (errno=\(code))"
        }
    }
}

/// Lightweight loopback-only (`127.0.0.1`) HTTP/1.1 control bridge exposing
/// `/api/v1/health`, `/api/v1/state`, `/api/v1/logs`, and `/api/v1/cli` to `RigSimSession`.
public final class LocalHttpControlServer: @unchecked Sendable {
    public static let defaultPort: UInt16 = 17826
    private static let maxRequestBytes = 65_536

    private let requestedPort: UInt16
    private let session: RigSimSession
    private let applyCliLineHandler: @Sendable (String) throws -> [PeripheralEffect]
    private let runtimeStateProvider: @Sendable () -> HostRuntimeState?
    private let onLog: @Sendable (String) -> Void

    private let stateLock = NSLock()
    private let acceptQueue = DispatchQueue(label: "org.cyclestop.rigsim.http-accept", qos: .utility)
    private let workerQueue = DispatchQueue(
        label: "org.cyclestop.rigsim.http-worker",
        qos: .userInitiated,
        attributes: .concurrent
    )

    private var listenFd: Int32 = -1
    private var isRunning = false
    private var actualPort: UInt16 = 0

    /// The bound loopback port (`> 0` after `start()` succeeds, including when `port: 0` was requested).
    public var boundPort: UInt16 {
        stateLock.withLock { actualPort }
    }

    /// Creates an HTTP control bridge attached directly to a `CoreBluetoothPeripheralHost`.
    public convenience init(
        host: CoreBluetoothPeripheralHost,
        port: UInt16 = LocalHttpControlServer.defaultPort,
        onLog: (@Sendable (String) -> Void)? = nil
    ) {
        self.init(
            session: host.session,
            port: port,
            applyCliLineHandler: { line in
                try host.applyCliLine(line)
            },
            runtimeStateProvider: {
                host.runtimeState()
            },
            onLog: onLog
        )
    }

    /// Creates an HTTP control bridge directly over a `RigSimSession` (ideal for tests or headless harnesses).
    public init(
        session: RigSimSession,
        port: UInt16 = LocalHttpControlServer.defaultPort,
        applyCliLineHandler: (@Sendable (String) throws -> [PeripheralEffect])? = nil,
        runtimeStateProvider: (@Sendable () -> HostRuntimeState?)? = nil,
        onLog: (@Sendable (String) -> Void)? = nil
    ) {
        self.session = session
        self.requestedPort = port
        self.applyCliLineHandler = applyCliLineHandler ?? { line in
            try session.applyCliLine(line: line)
        }
        self.runtimeStateProvider = runtimeStateProvider ?? { nil }
        self.onLog = onLog ?? { _ in }
    }

    deinit {
        stop()
    }

    /// Binds to `127.0.0.1:<port>` and begins accepting loopback HTTP requests asynchronously.
    @discardableResult
    public func start() throws -> UInt16 {
        try stateLock.withLock {
            if isRunning {
                return actualPort
            }

            let fd = Darwin.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP)
            guard fd >= 0 else {
                throw LocalHttpServerError.socketCreationFailed(errnoCode: errno)
            }

            var reuseAddr: Int32 = 1
            _ = setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuseAddr, socklen_t(MemoryLayout<Int32>.size))

            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = requestedPort.bigEndian
            addr.sin_addr = in_addr(s_addr: UInt32(0x7F00_0001).bigEndian) // 127.0.0.1

            let bindRes = withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    Darwin.bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            guard bindRes == 0 else {
                let err = errno
                Darwin.close(fd)
                throw LocalHttpServerError.bindFailed(port: requestedPort, errnoCode: err)
            }

            guard Darwin.listen(fd, 32) == 0 else {
                let err = errno
                Darwin.close(fd)
                throw LocalHttpServerError.listenFailed(errnoCode: err)
            }

            var boundAddr = sockaddr_in()
            var boundLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let nameRes = withUnsafeMutablePointer(to: &boundAddr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    Darwin.getsockname(fd, sockPtr, &boundLen)
                }
            }
            guard nameRes == 0 else {
                let err = errno
                Darwin.close(fd)
                throw LocalHttpServerError.socknameFailed(errnoCode: err)
            }

            self.listenFd = fd
            self.actualPort = UInt16(bigEndian: boundAddr.sin_port)
            self.isRunning = true

            let portToLog = self.actualPort
            self.acceptQueue.async { [weak self] in
                self?.acceptLoop(listenFd: fd)
            }
            self.onLog("[HTTP] [SYS] 本地控制桥已监听 http://127.0.0.1:\(portToLog)")
            return portToLog
        }
    }

    /// Stops accepting new connections and closes the listening socket.
    public func stop() {
        let fdToClose: Int32 = stateLock.withLock {
            guard isRunning else { return -1 }
            isRunning = false
            let fd = listenFd
            listenFd = -1
            actualPort = 0
            return fd
        }
        if fdToClose >= 0 {
            _ = Darwin.shutdown(fdToClose, SHUT_RDWR)
            Darwin.close(fdToClose)
        }
    }

    // MARK: - Accept & Connection Handling

    private func acceptLoop(listenFd: Int32) {
        while true {
            var clientAddr = sockaddr_in()
            var clientLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let clientFd = withUnsafeMutablePointer(to: &clientAddr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    Darwin.accept(listenFd, sockPtr, &clientLen)
                }
            }

            if clientFd < 0 {
                let stillRunning = stateLock.withLock { isRunning }
                if !stillRunning {
                    break
                }
                if errno == EINTR {
                    continue
                }
                break
            }

            workerQueue.async { [weak self] in
                self?.handleClient(fd: clientFd)
            }
        }
    }

    private func handleClient(fd: Int32) {
        defer { Darwin.close(fd) }

        var noSigPipe: Int32 = 1
        _ = setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

        var timeout = timeval(tv_sec: 2, tv_usec: 0)
        _ = setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        _ = setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))

        guard let request = readHttpRequest(fd: fd) else {
            sendResponse(
                fd: fd,
                statusCode: 400,
                statusText: "Bad Request",
                jsonBody: encodeJsonObject(["ok": false, "error": "malformed HTTP request"])
            )
            return
        }

        let response = routeRequest(request)
        sendResponse(
            fd: fd,
            statusCode: response.statusCode,
            statusText: response.statusText,
            jsonBody: response.body
        )
    }

    // MARK: - HTTP Parsing & Routing

    private struct HttpRequest {
        let method: String
        let path: String
        let query: [String: String]
        let headers: [String: String]
        let body: Data
    }

    private struct HttpResponse {
        let statusCode: Int
        let statusText: String
        let body: String
    }

    private func readHttpRequest(fd: Int32) -> HttpRequest? {
        var buffer = Data()
        var chunk = [UInt8](repeating: 0, count: 4096)
        let headerDelimiter = Data([0x0D, 0x0A, 0x0D, 0x0A]) // \r\n\r\n

        var headerEndRange: Range<Data.Index>?
        while headerEndRange == nil && buffer.count < Self.maxRequestBytes {
            let n = Darwin.recv(fd, &chunk, chunk.count, 0)
            if n <= 0 {
                break
            }
            buffer.append(chunk, count: n)
            headerEndRange = buffer.range(of: headerDelimiter)
        }

        guard let delimiterRange = headerEndRange else {
            return nil
        }

        let headerData = buffer.subdata(in: buffer.startIndex..<delimiterRange.lowerBound)
        guard let headerString = String(data: headerData, encoding: .utf8) else {
            return nil
        }

        let lines = headerString.components(separatedBy: "\r\n")
        guard let requestLine = lines.first else {
            return nil
        }
        let reqParts = requestLine.split(separator: " ", omittingEmptySubsequences: true)
        guard reqParts.count >= 2 else {
            return nil
        }

        let method = String(reqParts[0]).uppercased()
        let rawTarget = String(reqParts[1])
        let (path, query) = parseTarget(rawTarget)

        var headers: [String: String] = [:]
        var contentLengthHeader: String?
        for line in lines.dropFirst() {
            if let colon = line.firstIndex(of: ":") {
                let key = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
                let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                if key == "content-length" {
                    if let existing = contentLengthHeader, existing != value {
                        return nil
                    }
                    contentLengthHeader = value
                }
                headers[key] = value
            }
        }

        let contentLength: Int
        if let rawLength = contentLengthHeader {
            guard !rawLength.isEmpty,
                  rawLength.allSatisfy({ $0.isASCII && $0.isNumber }),
                  let parsed = Int(rawLength),
                  parsed >= 0,
                  parsed <= Self.maxRequestBytes else {
                return nil
            }
            contentLength = parsed
        } else {
            contentLength = 0
        }

        var body = buffer.subdata(in: delimiterRange.upperBound..<buffer.endIndex)
        while body.count < contentLength {
            let remaining = contentLength - body.count
            let toRead = min(chunk.count, remaining)
            let n = Darwin.recv(fd, &chunk, toRead, 0)
            if n < 0 && errno == EINTR {
                continue
            }
            if n <= 0 {
                return nil
            }
            body.append(chunk, count: n)
        }

        guard body.count >= contentLength else {
            return nil
        }

        if body.count > contentLength {
            body = body.prefix(contentLength)
        }

        return HttpRequest(method: method, path: path, query: query, headers: headers, body: body)
    }

    private func parseTarget(_ rawTarget: String) -> (String, [String: String]) {
        guard let qIndex = rawTarget.firstIndex(of: "?") else {
            return (rawTarget, [:])
        }
        let path = String(rawTarget[..<qIndex])
        let queryPart = String(rawTarget[rawTarget.index(after: qIndex)...])
        var params: [String: String] = [:]
        for pair in queryPart.split(separator: "&") {
            let kv = pair.split(separator: "=", maxSplits: 1)
            if kv.count == 2 {
                let key = String(kv[0]).removingPercentEncoding ?? String(kv[0])
                let val = String(kv[1]).removingPercentEncoding ?? String(kv[1])
                params[key] = val
            } else if kv.count == 1 {
                let key = String(kv[0]).removingPercentEncoding ?? String(kv[0])
                params[key] = ""
            }
        }
        return (path, params)
    }

    private func routeRequest(_ req: HttpRequest) -> HttpResponse {
        switch (req.method, req.path) {
        case ("GET", "/api/v1/health"):
            let runtime = runtimeStateProvider()
            let payload: [String: Any] = [
                "status": "ok",
                "service": "rigsim-apple-host",
                "port": Int(boundPort),
                "advertising": runtime?.isAdvertising ?? false,
                "services_ready": runtime?.servicesReady ?? false,
                "queue_depth": runtime?.queueDepth ?? 0,
            ]
            return HttpResponse(statusCode: 200, statusText: "OK", body: encodeJsonObject(payload))

        case ("GET", "/api/v1/state"):
            do {
                let json = try session.snapshotJson()
                return HttpResponse(statusCode: 200, statusText: "OK", body: json)
            } catch {
                return HttpResponse(
                    statusCode: 500,
                    statusText: "Internal Server Error",
                    body: encodeJsonObject(["ok": false, "error": error.localizedDescription])
                )
            }

        case ("GET", "/api/v1/logs"):
            let since: UInt64
            let sinceParam: (name: String, value: String)?
            if let sinceSeqStr = req.query["since_seq"], !sinceSeqStr.isEmpty {
                sinceParam = ("since_seq", sinceSeqStr)
            } else if let sinceStr = req.query["since"], !sinceStr.isEmpty {
                sinceParam = ("since", sinceStr)
            } else {
                sinceParam = nil
            }

            if let sinceParam {
                guard let parsed = UInt64(sinceParam.value) else {
                    return HttpResponse(
                        statusCode: 400,
                        statusText: "Bad Request",
                        body: encodeJsonObject(["ok": false, "error": "invalid '\(sinceParam.name)' query parameter"])
                    )
                }
                since = parsed
            } else {
                since = 0
            }
            do {
                let json = try session.logsSinceJson(sinceSeq: since)
                return HttpResponse(statusCode: 200, statusText: "OK", body: json)
            } catch {
                return HttpResponse(
                    statusCode: 500,
                    statusText: "Internal Server Error",
                    body: encodeJsonObject(["ok": false, "error": error.localizedDescription])
                )
            }

        case ("POST", "/api/v1/cli"):
            guard let cliLine = extractCliLine(from: req.body, contentType: req.headers["content-type"]) else {
                return HttpResponse(
                    statusCode: 400,
                    statusText: "Bad Request",
                    body: encodeJsonObject(["ok": false, "error": "missing CLI command line (expected JSON {\"line\":\"...\"} or plain text)"])
                )
            }

            do {
                let effects = try applyCliLineHandler(cliLine)
                let stateJson = try session.snapshotJson()
                let encodedLine = encodeJsonString(cliLine)
                let body = "{\"ok\":true,\"line\":\(encodedLine),\"effects_count\":\(effects.count),\"state\":\(stateJson)}"
                return HttpResponse(statusCode: 200, statusText: "OK", body: body)
            } catch {
                return HttpResponse(
                    statusCode: 400,
                    statusText: "Bad Request",
                    body: encodeJsonObject(["ok": false, "error": error.localizedDescription])
                )
            }

        case (_, "/api/v1/health"), (_, "/api/v1/state"), (_, "/api/v1/logs"), (_, "/api/v1/cli"):
            return HttpResponse(
                statusCode: 405,
                statusText: "Method Not Allowed",
                body: encodeJsonObject(["ok": false, "error": "method not allowed"])
            )

        default:
            return HttpResponse(
                statusCode: 404,
                statusText: "Not Found",
                body: encodeJsonObject(["ok": false, "error": "endpoint not found"])
            )
        }
    }

    private func extractCliLine(from body: Data, contentType: String?) -> String? {
        guard !body.isEmpty else { return nil }
        let trimmedText = String(data: body, encoding: .utf8)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !trimmedText.isEmpty else { return nil }

        let looksLikeJson = (contentType?.lowercased().contains("application/json") ?? false)
            || trimmedText.hasPrefix("{")

        if looksLikeJson {
            if let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any] {
                if let line = obj["line"] as? String {
                    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
                    return trimmed.isEmpty ? nil : trimmed
                }
                if let command = obj["command"] as? String {
                    let trimmed = command.trimmingCharacters(in: .whitespacesAndNewlines)
                    return trimmed.isEmpty ? nil : trimmed
                }
            }
            return nil
        }

        return trimmedText
    }

    private func sendResponse(fd: Int32, statusCode: Int, statusText: String, jsonBody: String) {
        let bodyData = Data(jsonBody.utf8)
        let header = [
            "HTTP/1.1 \(statusCode) \(statusText)",
            "Content-Type: application/json; charset=utf-8",
            "Content-Length: \(bodyData.count)",
            "Cache-Control: no-store",
            "Connection: close",
            "",
            "",
        ].joined(separator: "\r\n")

        var packet = Data(header.utf8)
        packet.append(bodyData)

        packet.withUnsafeBytes { rawBuffer in
            guard let base = rawBuffer.baseAddress else { return }
            var totalSent = 0
            while totalSent < packet.count {
                let sent = Darwin.send(fd, base.advanced(by: totalSent), packet.count - totalSent, 0)
                if sent <= 0 {
                    break
                }
                totalSent += sent
            }
        }
    }

    private func encodeJsonObject(_ dict: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: dict, options: [.sortedKeys]),
              let str = String(data: data, encoding: .utf8) else {
            return "{\"ok\":false}"
        }
        return str
    }

    private func encodeJsonString(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value]),
              let arr = String(data: data, encoding: .utf8),
              arr.count >= 2 else {
            return "\"\""
        }
        return String(arr.dropFirst().dropLast())
    }
}
