import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

func httpTransport(to endpoint: URL) -> Transport {
    let url = endpoint.appendingPathComponent("v1/events")
    // No cookies and no cache: nothing here should leave a trace on the device.
    let session = URLSession(configuration: .ephemeral)
    return { body, completion in
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        session.dataTask(with: request) { _, response, _ in
            completion((response as? HTTPURLResponse)?.statusCode)
        }.resume()
    }
}
