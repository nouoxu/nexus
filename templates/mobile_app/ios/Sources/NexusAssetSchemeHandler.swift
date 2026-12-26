import Foundation
import WebKit

final class NexusAssetSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "nexusapp"
    static let originHost = "localhost"

    private let wwwRoot: URL

    init(wwwRoot: URL) {
        self.wwwRoot = wwwRoot.standardizedFileURL
        super.init()
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let reqUrl = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }

        var relPath = reqUrl.path
        if relPath.hasPrefix("/") {
            relPath.removeFirst()
        }
        if relPath.isEmpty {
            relPath = "index.html"
        }

        let candidate = wwwRoot.appendingPathComponent(relPath).standardizedFileURL
        let rootPrefix = wwwRoot.path.hasSuffix("/") ? wwwRoot.path : (wwwRoot.path + "/")
        guard candidate.path == wwwRoot.path || candidate.path.hasPrefix(rootPrefix) else {
            sendStatus(403, reqUrl: reqUrl, task: urlSchemeTask)
            return
        }

        guard let data = try? Data(contentsOf: candidate) else {
            sendStatus(404, reqUrl: reqUrl, task: urlSchemeTask)
            return
        }

        let mime = Self.mimeType(for: candidate.pathExtension.lowercased())
        let total = data.count

        if let rangeHeader = urlSchemeTask.request.value(forHTTPHeaderField: "Range"),
           let (start, end) = Self.parseRange(header: rangeHeader, totalLength: total) {
            let slice = data.subdata(in: start..<(end + 1))
            let headers: [String: String] = [
                "Content-Type": mime,
                "Content-Length": String(slice.count),
                "Content-Range": "bytes \(start)-\(end)/\(total)",
                "Accept-Ranges": "bytes",
                "Access-Control-Allow-Origin": "*",
                "Cache-Control": "no-cache"
            ]
            if let resp = HTTPURLResponse(url: reqUrl, statusCode: 206, httpVersion: "HTTP/1.1", headerFields: headers) {
                urlSchemeTask.didReceive(resp)
                urlSchemeTask.didReceive(slice)
                urlSchemeTask.didFinish()
                return
            }
        }

        let headers: [String: String] = [
            "Content-Type": mime,
            "Content-Length": String(total),
            "Accept-Ranges": "bytes",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-cache"
        ]
        if let resp = HTTPURLResponse(url: reqUrl, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers) {
            urlSchemeTask.didReceive(resp)
            urlSchemeTask.didReceive(data)
            urlSchemeTask.didFinish()
        } else {
            urlSchemeTask.didFailWithError(URLError(.cannotParseResponse))
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        // Synchronous in-bundle reads finish immediately.
    }

    private func sendStatus(_ code: Int, reqUrl: URL, task: WKURLSchemeTask) {
        let headers = ["Content-Type": "text/plain; charset=utf-8", "Content-Length": "0"]
        if let resp = HTTPURLResponse(url: reqUrl, statusCode: code, httpVersion: "HTTP/1.1", headerFields: headers) {
            task.didReceive(resp)
            task.didFinish()
        } else {
            task.didFailWithError(URLError(.fileDoesNotExist))
        }
    }

    private static func parseRange(header: String, totalLength: Int) -> (Int, Int)? {
        guard totalLength > 0, header.hasPrefix("bytes=") else { return nil }
        let spec = header.dropFirst("bytes=".count).split(separator: ",").first ?? ""
        let parts = spec.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 2 else { return nil }
        let startStr = String(parts[0]).trimmingCharacters(in: .whitespaces)
        let endStr = String(parts[1]).trimmingCharacters(in: .whitespaces)
        if startStr.isEmpty {
            guard let suffix = Int(endStr), suffix > 0 else { return nil }
            let start = max(0, totalLength - suffix)
            return (start, totalLength - 1)
        }
        guard let start = Int(startStr), start >= 0, start < totalLength else { return nil }
        let end: Int
        if endStr.isEmpty {
            end = totalLength - 1
        } else if let parsedEnd = Int(endStr) {
            end = min(totalLength - 1, parsedEnd)
        } else {
            return nil
        }
        guard end >= start else { return nil }
        return (start, end)
    }

    static func mimeType(for ext: String) -> String {
        switch ext {
        case "wasm": return "application/wasm"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "html", "htm": return "text/html; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "svg": return "image/svg+xml"
        case "mp3": return "audio/mpeg"
        case "m4a": return "audio/mp4"
        case "wav": return "audio/wav"
        case "ogg": return "audio/ogg"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }
}
