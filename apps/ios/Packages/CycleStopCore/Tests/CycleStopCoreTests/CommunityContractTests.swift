import CryptoKit
import Foundation
import Testing
@testable import CycleStopCore

struct CommunityContractTests {
    @Test func publicClient() throws {
        guard CycleKitAuthConstants.community else { return }
        let guest = CloudRuntimeConfiguration.resolve(buildMode: .demo)
        #expect(!guest.isCloudEnabled)
        #expect(CycleKitBleAdapterMode.defaultMode(for: CommunitySession.configuration.buildMode) == .rigsim)
        let login = try OAuthPkceHelper.beginLogin()
        let second = try OAuthPkceHelper.beginLogin()
        #expect(login.state != second.state)
        #expect(login.pkce.codeVerifier != second.pkce.codeVerifier)
        #expect(OAuthPkceHelper.verifyPkceS256(codeVerifier: login.pkce.codeVerifier, expectedCodeChallenge: login.pkce.codeChallenge))
        let url = try #require(URLComponents(string: login.authorizeUrl))
        #expect(url.path == "/oauth/authorize")
        #expect(login.authorizeUrl.hasPrefix(CycleKitAuthConstants.defaultPlatformOrigin + "/oauth/authorize?"))
        let params = Dictionary(uniqueKeysWithValues: (url.queryItems ?? []).map { ($0.name, $0.value ?? "") })
        #expect(Set(params.keys) == ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "scope", "resource"])
        #expect(params["client_id"] == CycleKitAuthConstants.iosStaticClientId)
        #expect(params["redirect_uri"] == "cn.cyclestop.cyclekit://oauth/callback")
        #expect(params["response_type"] == "code")
        #expect(params["code_challenge_method"] == "S256")
        #expect(params["resource"] == CycleKitAuthConstants.defaultApiOrigin + "/community")
        #expect(CycleKitAuthConstants.issuer == CycleKitAuthConstants.defaultApiOrigin + "/oauth")
        #expect(Set(CommunitySession.scopes(upload: false)) == ["read:profile", "read:training_load", "read:activities", "read:workouts"])
        #expect(CommunitySession.scopes(upload: true).last == "write:activities")
        let callback = login.redirectUri + "?code=test&state=" + login.state
        var pending: PendingOAuthRequest? = login
        let (code, _) = try CommunitySession.consume(callback, pending: &pending)
        #expect(code == "test")
        #expect(throws: OAuthErrorCode.noPendingLogin) { try CommunitySession.consume(callback, pending: &pending) }
        for invalid in [callback + "#x", callback + "&code=extra", callback + "&state=x", callback + "x",
                        callback.replacingOccurrences(of: "oauth/", with: "user@oauth/"), callback.replacingOccurrences(of: "callback?", with: "callback/?")] {
            pending = login
            #expect(throws: (any Error).self) { try CommunitySession.consume(invalid, pending: &pending) }
            #expect(pending == nil)
        }
    }

    @Test func admissionAndRoutes() throws {
        let record: [String: Any] = ["status": "ACTIVE", "mainAccess": true, "authKind": "community_oauth",
                                     "clientCategory": "community", "clientId": CycleKitAuthConstants.iosStaticClientId, "userId": "1001"]
        let profile = try CommunitySession.validateAdmission(JSONSerialization.data(withJSONObject: record))
        #expect(profile.userId == "1001")
        for key in record.keys {
            var invalid = record
            invalid[key] = "invalid"
            #expect(throws: (any Error).self) { try CommunitySession.validateAdmission(JSONSerialization.data(withJSONObject: invalid)) }
        }
        for bad: Any in ["01", "0", "-1", " 2", 1] {
            var invalid = record
            invalid["userId"] = bad
            #expect(throws: (any Error).self) { try CommunitySession.validateAdmission(JSONSerialization.data(withJSONObject: invalid)) }
        }
        for key in ["athleteId", "version"] {
            for invalid: Any in ["0", "01", "-1", "abc", "18446744073709551616", 1] {
                var profile: [String: Any] = ["athleteId": "2002", "version": "18446744073709551615"]
                profile[key] = invalid
                #expect(throws: (any Error).self) { try CommunitySession.validateProfile(JSONSerialization.data(withJSONObject: profile)) }
            }
        }
        func allows(_ path: String, _ method: String) -> Bool {
            var request = URLRequest(url: URL(string: CycleKitAuthConstants.defaultApiOrigin + path)!)
            request.httpMethod = method
            return CloudTransport.allowed(request)
        }
        for path in ["/oauth/token", "/oauth/revoke", "/v1/me/admission", "/platform/api/v1/main/activity-fit-uploads"] {
            #expect(allows(path, "POST"))
            #expect(!allows(path, "GET"))
        }
        for path in ["/v1/me/profile", "/platform/api/v1/main/day-training", "/platform/api/v1/main/planned-workouts",
                     "/platform/api/v1/main/athlete", "/platform/api/v1/workouts/official", "/platform/api/v1/workouts/official/sample"] {
            #expect(allows(path, "GET"))
            #expect(!allows(path, "POST"))
        }
        for path in ["/other", "/platform/api/v1/workouts/official/../private", "/platform/api/v1/workouts/official/a%2Fb"] {
            #expect(!allows(path, "GET"))
        }
        if CycleKitAuthConstants.community {
            let body = PendingFitUploadContract.buildMultipartBody(boundary: "sample", fitData: Data(), title: nil, clientActivityId: nil)
            #expect(String(decoding: body, as: UTF8.self).contains("name=\"uploadSource\"\r\n\r\ncommunity\r\n"))
        }
    }

    @Test func rawWorkoutIntegrity() throws {
        func digest(_ raw: String) -> String {
            "sha256:" + SHA256.hash(data: Data(raw.utf8)).map { String(format: "%02x", $0) }.joined()
        }
        for extra in ["", ",\"trainingLoad\":25", ",\"trainingLoad\":26", ",\"trainingLoad\":true"] {
            let raw = " {\"id\":\"sample\",\"metrics\":{\"\(WorkoutWire.legacyLoadKey)\":25\(extra)}} "
            let hash = digest(raw)
            let metrics = WorkoutWire.verified(raw, hash: hash)?["metrics"] as? [String: Any]
            #expect(metrics?[WorkoutWire.legacyLoadKey] == nil)
            #expect((metrics?["trainingLoad"] as? Int == 25) == (extra.isEmpty || extra.hasSuffix("25")))
            #expect(WorkoutWire.verified(raw + " ", hash: hash) == nil)
            let record: [String: Any] = ["canonicalPayload": raw, "item": ["contentHash": hash, "workoutId": "sample"]]
            let bytes = try JSONSerialization.data(withJSONObject: ["entries": [record]])
            let copy = bytes
            let catalog = CatalogJsonParser.parseOfficialWorkoutsCache(jsonData: bytes)
            if extra.isEmpty || extra.hasSuffix("25") {
                #expect(catalog.first?.loadPoints == 25)
            } else {
                #expect(catalog.isEmpty)
            }
            #expect(bytes == copy)
            var tampered = record
            tampered["canonicalPayload"] = raw + " "
            let corrupted = try JSONSerialization.data(withJSONObject: ["entries": [tampered]])
            #expect(CatalogJsonParser.parseOfficialWorkoutsCache(jsonData: corrupted).isEmpty)
            if case .corrupt = RideSessionCommandBuilder.lookupWorkoutInOfficialCache(workoutId: "sample", cacheData: corrupted) {
                continue
            }
            Issue.record("Corrupt cache entry passed engine lookup")
        }
    }
}
