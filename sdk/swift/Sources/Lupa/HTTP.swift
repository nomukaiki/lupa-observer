import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Calls the gRPC method in `proto/lupa/v1/collector.proto` over the Connect protocol: a plain
/// POST of the message, answered with an HTTP status.
func httpTransport(to endpoint: URL) -> Transport {
    let url = endpoint.appendingPathComponent("lupa.v1.CollectorService/Collect")
    // No cookies and no cache: nothing here should leave a trace on the device.
    let session = URLSession(configuration: .ephemeral)
    return { body, completion in
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("application/proto", forHTTPHeaderField: "Content-Type")
        request.setValue("1", forHTTPHeaderField: "Connect-Protocol-Version")
        request.httpBody = body
        session.dataTask(with: request) { _, response, _ in
            completion((response as? HTTPURLResponse)?.statusCode)
        }.resume()
    }
}
