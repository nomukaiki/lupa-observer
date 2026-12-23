#if canImport(SwiftUI)
import SwiftUI

extension View {
    /// Records a screen view each time this view appears.
    public func lupaScreen(_ name: String) -> some View {
        onAppear { Lupa.screen(name) }
    }
}
#endif
