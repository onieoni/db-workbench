import AppKit
import WebKit
@main struct HostTests {
    static func main() {
        let origin = URL(string:"http://127.0.0.1:1234")!
        for (url, main, version, expected) in [
            ("http://127.0.0.1:1234/",true,"0.2.0",true),
            ("http://127.0.0.1:1234/",false,"0.2.0",false),
            ("https://example.org/",true,"0.2.0",false),
            ("http://127.0.0.1:4321/",true,"0.2.0",false),
            ("http://127.0.0.1:1234/",true,"../../bad",false)] {
            precondition(NativeUpdates.accepts(URL(string:url),origin:origin,mainFrame:main,version:version) == expected)
        }
        print("Native update host bridge tests passed")
    }
}
