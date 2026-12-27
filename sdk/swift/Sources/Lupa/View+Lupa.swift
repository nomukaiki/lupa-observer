#if canImport(SwiftUI)
import SwiftUI

extension View {
    /// Records a screen view each time this view appears.
    public func lupaScreen(_ name: String) -> some View {
        modifier(LupaScreen(name: name))
    }
}

/// Also says when the screen goes away, so that after closing a sheet the screen under it counts again.
private struct LupaScreen: ViewModifier {
    let name: String
    @State private var id = UUID()

    func body(content: Content) -> some View {
        content
            .onAppear { Lupa.appeared(name, id: id) }
            .onDisappear { Lupa.disappeared(id: id) }
    }
}
#endif
