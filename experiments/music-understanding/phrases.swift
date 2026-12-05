// macOS 27+. Pass local, licensed recordings as paths; the system analyzes them on device.
import AVFoundation
import Foundation
import MusicUnderstanding

struct PhraseReport: Encodable {
    let file: String
    let seconds: Double
    let phrases: [[Double]]
}

func report(for path: String) async throws {
    let url = URL(fileURLWithPath: path)
    let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
    let session = try await MusicUnderstandingSession(asset: asset)
    let result = try await session.analyze(for: [.structure])
    let ranges = result.structure?.phrases ?? []
    let report = PhraseReport(file: url.lastPathComponent, seconds: try await asset.load(.duration).seconds,
                              phrases: ranges.map { [$0.start.seconds, $0.end.seconds] })
    print(String(decoding: try JSONEncoder().encode(report), as: UTF8.self))
}

do {
    for path in CommandLine.arguments.dropFirst() {
        try await report(for: path)
    }
} catch {
    FileHandle.standardError.write(Data("Music Understanding: \(error)\n".utf8))
    exit(EXIT_FAILURE)
}
