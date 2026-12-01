# Oryvia — Quy Ước Phân Loại Mã Nguồn & Vòng Đời Đóng Gói Phát Hành

> **Tài liệu quy chuẩn kỹ thuật:** Quy định rõ ràng ranh giới giữa mã nguồn Git, dữ liệu biên dịch cục bộ, bản dựng kiểm thử review trên máy ảo, ứng viên phát hành (candidate) và gói phân phối chính thức trên GitHub Releases.

---

## 1. Phân Tầng Dữ Liệu Dự Án

| Tầng Dữ Liệu | Đường Dẫn / Định Danh | Quy Tắc Quản Lý Trong Git | Bản Chất & Mục Đích Sử Dụng |
| :--- | :--- | :---: | :--- |
| **1. Source Git** | `src/`, `src-tauri/`, `installer-app/`, `installer/`, `scripts/`, `tests/`, `branding/`, `public/`, `docs/` (ngoại trừ `docs/chat/`), `migration/`, `install_safety.rs`, `taskbar_restore.rs`, lockfiles, configs | **Tracked & Committed** | Toàn bộ mã nguồn, tài nguyên, công cụ đóng gói và hồ sơ cần thiết để xây dựng ứng dụng từ nguồn sạch (lưu ý: việc tái lập binary byte-for-byte phụ thuộc vào môi trường toolchain, thời gian biên dịch và cấu hình build). |
| **2. Generated / Cache Local** | `node_modules/`, `target/` (~14 GB), `dist/`, `gen/`, `payload.zip` | **Ignored Triệt Để** | Dữ liệu nhị phân và cache sinh ra tự động khi cài đặt dependencies hoặc biên dịch ứng dụng; có thể tạo lại khi có kết nối mạng và bộ công cụ phát triển cần thiết (Node/Bun, Rust stable toolchain, Cargo, Tauri CLI v2). |
| **3. Review Builds (lịch sử)** | `release-review/<timestamp>/` | **Ignored Triệt Để** | Các bản dựng review từ quy trình cũ, giữ nguyên để tra cứu; không tạo thêm tầng build này trong quy trình hiện hành. Có thể ở trạng thái PASS, FAIL hoặc chưa nghiệm thu. |
| **4. Release Candidate** | `release-candidate/<version>-<build-id>/` | **Ignored Triệt Để** | Một bộ artifact production-config được build trực tiếp một lần ở Phase 3; người dùng kiểm thử chính bộ này, rồi Phase 4 publish nguyên artifact đã nghiệm thu. |
| **5. GitHub Release Assets** | Tải lên trang GitHub Releases tag `v<version>` | **KHÔNG commit vào Git tree** | Các file nhị phân phân phối chính thức cho người dùng và updater client. |

---

## 2. Quy Chuẩn Vòng Đời Bản Dựng (Build Lifecycle)

**Quy trình hiện hành được phê duyệt ngày 2026-11-30:** Phase 2 chỉ đồng bộ source/version và tạo source review ZIP, không build installer. Phase 3 cần cho phép riêng để tạo **một** bộ candidate production-config trong `release-candidate/<version>-<build-id>`. Không tạo Review Build riêng trước candidate. Phase 4 publish chính xác artifact người dùng đã kiểm thử, không rebuild khi source/artifact không đổi.

```mermaid
flowchart TD
    A["Phase 2: Source/version 1.0.2 + automated tests + source ZIP"] --> B["ChatGPT review / người dùng cho phép Phase 3"]
    B --> C["Phase 3: Build một production-config candidate"]
    C --> D["release-candidate/version-build-id: giữ hash và toàn bộ artifact"]
    D --> E["Người dùng cài/nâng cấp và kiểm thử Windows"]
    E --> F{"Nghiệm thu?"}
    F -- "Đạt" --> G["Phase 4: Publish chính artifact đã kiểm thử; không rebuild"]
    F -- "Cần sửa source" --> H["Sửa / candidate mới / kiểm thử lại; giữ candidate cũ"]
    H --> C
```

### 2.0. Toàn vẹn source và giới hạn OTA

- Sau mọi sửa source cuối cùng, chạy `scripts/package-source-audit.ps1 -OutputDirectory <thư-mục-mới>` (không `-BaselineManifest`) để tạo lại `SOURCE_MANIFEST.sha256` và source ZIP. Mỗi dòng là SHA-256 lowercase, hai dấu cách, relative/path; sort ordinal theo path. Manifest không tự hash nhưng có trong ZIP.
- Release source packaging phải fail-closed nếu thiếu/thừa path hoặc hash không khớp manifest; sau khi đóng ZIP đối chiếu từng entry/hash và manifest được nhúng. Không dùng manifest cũ để chứng minh source mới.
- `scripts/release.ps1 -DryRun` chỉ validation và in kế hoạch, giữ early return trước signing credential/environment, build và ghi output. Default version hiện hành là 1.0.2, output kế hoạch ở `release-candidate/1.0.2-<build-id>`; có thể truyền `-Version` tường minh. Không chạy nhánh build ở Phase 2.
- Kiểm thử nâng cấp qua installer cục bộ **không đồng nghĩa** OTA online PASS. Luồng 1.0.1 → 1.0.2 cần client truy cập được `latest.json` và signed updater asset tại endpoint test/prerelease phù hợp, được người dùng cho phép. Không tự publish để tạo endpoint.
- Trạng thái OTA 1.0.1 → 1.0.2 hiện là **NOT RUN**, chờ Phase 3 và điều kiện endpoint. Không coi tên thư mục candidate hoặc automated tests là nghiệm thu runtime.
- Nếu build inputs thay đổi sau khi thử nghiệm, cần candidate binary mới và kiểm thử lại. Nếu chỉ Git metadata/tài liệu không tham gia build thay đổi và có bằng chứng hash inputs không đổi, giữ binary/chữ ký đã kiểm tra, tạo source/metadata preparation riêng và xác minh lại; không ghi đè candidate gốc.

### 2.1. Bản Dựng Review — lịch sử (`release-review/<timestamp>/`)

Phần này ghi lại quy trình và ví dụ 1.0.0 trước ngày 2026-11-30. Không phải bước build của Phase 2–4 hiện hành.
- Được tạo tự động bởi lệnh:
  ```powershell
  ./scripts/release.ps1 -Version "1.0.0"
  ```
- Mỗi thư mục review mang dấu thời gian độc lập (`YYYY-MM-DD_HHmmss`) và chứa đầy đủ 8 thành phần:
  1. `Oryvia-Setup-1.0.0.exe` (Custom Setup UI).
  2. `Oryvia_1.0.0_x64-setup.exe` (NSIS Silent Updater).
  3. `Oryvia_1.0.0_x64-setup.exe.sig` (Chữ ký số Minisign Ed25519).
  4. `oryvia-1.0.0-portable-windows-x64.zip` (Bản portable).
  5. `oryvia-1.0.0-source.zip` (Source archive sạch).
  6. `latest.json` (Updater manifest).
  7. `notes.md` (Ghi chú phát hành).
  8. `SHA256SUMS.txt` (Mã băm SHA-256 xác thực).
- **Lưu ý:** Thư mục review có thể chứa các bản build thất bại (build dở dang do thiếu key, lỗi script) hoặc các bản review trung gian. Việc tồn tại một thư mục trong `release-review/` **không đồng nghĩa** với việc bản build đó đã được nghiệm thu.

### 2.2. Ứng Viên Phát Hành (`release-candidate/<version>-<build-id>/`)
- **Phân định hai trạng thái rõ ràng:**
  1. **Candidate được tạo trực tiếp để nghiệm thu:** Một bộ artifact production-config duy nhất, build ở Phase 3 sau khi được cho phép, để người dùng cài và kiểm thử Windows.
  2. **Bản đã nghiệm thu và được phép phát hành:** Bản candidate đã hoàn thành các bước kiểm tra thực tế theo phạm vi mong muốn của người duy trì dự án và được phê duyệt xuất bản.
- **Nguyên tắc xác thực:**
  - **Thao tác đổi tên thư mục đơn thuần không chứng minh được bản build đã được kiểm thử.** Kết quả kiểm tra phải luôn gắn liền với phạm vi kiểm thử cụ thể, số hiệu phiên bản và bảng mã băm SHA-256 đối chiếu của từng file artifact.
  - Tuyệt đối không tự ý tạo hoặc điền các biên bản nghiệm thu giả mạo khi chưa có kết quả kiểm thử thực tế từ người dùng.
- **Checklist & Mẫu biên bản đề xuất (Không phải cổng phê duyệt bắt buộc cứng):**
  - Danh mục 12 kịch bản trong `CHECKLIST_WINDOWS_VM.md` và mẫu biên bản `RELEASE_APPROVAL.json` là **tài liệu đề xuất và hỗ trợ kiểm thử**, giúp người dùng có cơ sở đối chiếu rõ ràng; chúng không phải là điều kiện cổng kỹ thuật tự động ngăn cản quy trình nếu người dùng có kế hoạch kiểm thử theo phạm vi riêng.
- **Lộ trình kiểm thử lịch sử (1.0.0 / 1.0.1, giữ để tra cứu):**
  - Người duy trì dự án dự kiến nghiệm thu cục bộ trên máy ảo Windows VM cho phiên bản 1.0.0 (cài đặt per-user/all-users, khởi động cùng Windows, phím tắt, giao diện Dynamic Island/Dock song ngữ, và gỡ cài đặt sạch).
  - Luồng cập nhật trực tuyến N → N+1 (tự động tải và cập nhật từ 1.0.0 lên 1.0.1 qua GitHub Releases) sẽ được kiểm thử thực tế khi phát hành bản 1.0.1.
  - Phần chưa kiểm thử trực tuyến này được công khai minh bạch trong tài liệu phát hành, không tự ý chuyển thành một cổng phê duyệt nhân tạo làm trì hoãn phát hành 1.0.0.

### 2.3. Bộ Phát Hành Phân Phối Chính Thức (GitHub Release Assets)
- Được đính kèm trực tiếp lên phần **Assets** của GitHub Release tại `https://github.com/panchi146/Oryvia/releases/tag/v<version>`.
- **Tuyệt đối không commit các file nhị phân này vào cây mã nguồn Git** nhằm tránh làm phình to dung lượng kho lưu trữ.
- **Minh bạch về chữ ký số:**
  - File cập nhật NSIS `Oryvia_1.0.0_x64-setup.exe` đi kèm chữ ký số **Minisign Ed25519** (`.sig`) phục vụ riêng cho cơ chế xác thực an toàn của `tauri-plugin-updater`.
  - File thực thi Windows **chưa được ký chứng chỉ số doanh nghiệp Microsoft Authenticode** (trạng thái `NotSigned`). Tài liệu phát hành không được gọi nhầm chữ ký Minisign là "Authenticode-signed".

---

## 3. Quy Tắc Bảo Vệ Hồ Sơ Phát Triển & Tính Toàn Vẹn

1. **Phân định Hồ sơ Phát triển & Báo cáo Chat Cục bộ (`docs/chat/`):**
   - Thư mục `docs/chat/` chứa các biên bản làm việc và báo cáo kỹ thuật từng phiên trao đổi với AI, được lưu giữ trên máy cục bộ phục vụ tra cứu cá nhân, **không đưa vào repository công khai hoặc gói source ZIP phân phối (`oryvia-1.0.0-source.zip`)**. Quy định cũ yêu cầu không bao giờ ignore `docs/chat/` đã được bãi bỏ.
   - Toàn bộ tri thức kỹ thuật, phân tích kiến trúc, quy chuẩn vận hành và giải pháp khắc phục sự cố cần duy trì lâu dài **phải được tổng hợp một cách có hệ thống vào các tài liệu chuyên biệt**:
     - Đặc tả kỹ thuật & Hướng dẫn AI: `docs/development/PROJECT_SPEC.md`, `AGENTS.md`.
     - Kiến trúc, nguồn gốc & bản quyền: `docs/architecture/ORYVIA_README.md`, `NOTICE`, `LICENSE`.
     - Sổ tay theo dõi sự cố & bài học kinh nghiệm: `docs/ISSUE_LOG.md`.
     - Tài liệu hướng dẫn cài đặt & cấu hình: `docs/guides/SETTINGS.md`, `docs/readme/README.vi.md`, `README.md`.
   - **Tài liệu công khai không được phụ thuộc duy nhất vào các báo cáo chat bị loại khỏi repo.** Mọi dẫn chiếu phải trỏ tới các tài liệu công khai nêu trên hoặc được tóm tắt đầy đủ ngữ cảnh trực tiếp.
   - **Bảo mật tuyệt đối:** Nghiêm cấm đưa private key, API token, mật khẩu hoặc bất kỳ credential cá nhân nào vào các tài liệu tổng hợp.
   - Sổ tay quản lý sự cố `docs/ISSUE_LOG.md` và các tài liệu kiến trúc tiếp tục được quản lý chặt chẽ trong Git (`Tracked`).
2. **Bảo toàn artifact cũ:**
   - Tuyệt đối không xóa, di chuyển hoặc ghi đè lên các gói review đã ký hoặc các bản phát hành lịch sử.
   - Khi build inputs thay đổi, tạo candidate binary mới với timestamp mới. Thay đổi tài liệu/tooling không tham gia build chỉ cần bộ source/metadata preparation riêng sau khi chứng minh build inputs không đổi.
3. **Đồng bộ hóa Corresponding Source Archive:**
   - Freeze binary và chữ ký theo SHA-256 sau kiểm thử. Source/docs/tooling/metadata thay đổi phải có manifest/source ZIP/checksum mới trong thư mục preparation riêng; giữ candidate gốc. Chỉ tái sử dụng binary khi đối chiếu được build inputs không đổi. Sau duyệt cuối, publish đúng tập asset đã chốt hash; không rebuild hoặc ký lại artifact không đổi.

## 4. Chuẩn hóa một lần cho v1.0.2

Local history cũ và lịch sử public có thể không cùng ancestry. Việc chuẩn bị v1.0.2 được người dùng cho phép giữ nguyên history local và working tree, tạo safety ref local, fetch remote, rồi đặt riêng branch preparation về `origin/main` bằng mixed reset sau preflight/backup. Đây là ngoại lệ một lần, không phải bước lặp lại mỗi release. Không merge unrelated histories, force-push hoặc mang safety refs/history chứa báo cáo chat lên GitHub. `master` cũ và các báo cáo local được giữ trên máy.

Binary candidate 1.0.2 đã được build và xác minh artifact; chưa tuyên bố Windows installer/UAC/uninstall hoặc OTA runtime PASS. Preparation source/notes/metadata giữ riêng trong `release-candidate/<version>-final-staging/` (hoặc tên mới nếu đã tồn tại), không thay candidate gốc. Khi thay docs/tooling sau build, đối chiếu source build-related, cấu hình, lockfiles, includes/resources và payload với source ZIP candidate, rồi mới tái sử dụng binary. `scripts/release.ps1` đọc Git log chỉ để tạo notes dự phòng; không dùng Git commit ID cho executable. Không gọi lại full script chỉ để finalization.

## 5. Quy trình chuẩn cho các phiên bản tiếp theo

Mọi AI Agent phải đọc `AGENTS.md` và tài liệu liên quan trước mỗi tác vụ, kể cả phiên chat mới; không dựa vào lịch sử chat. Quy tắc và quyết định lâu dài phải được duy trì trong repository với nội dung portable, không gắn với tài khoản máy, backup path, commit hash hoặc số file của một lần phát hành.

Yêu cầu thực hiện “push code” cho phép audit, selective stage, commit và push đúng phạm vi người dùng yêu cầu khi các kiểm tra đạt. Chỉ kiểm tra hoặc chuẩn bị push không cho phép push. Push source không cho phép tạo tag, publish Release hoặc upload assets. Không bỏ qua hooks hay remote policy.

1. Kiểm tra status, branch, HEAD, upstream và fetch/push remote trước phát triển; fetch khi được phép, xác minh ancestry/đồng bộ trước sửa. Mặc định dùng `main`, giữ local cache và báo cáo riêng; không đổi branch nếu có nguy cơ ảnh hưởng dữ liệu.
2. Thống nhất phạm vi lỗi/tính năng, giới hạn thay đổi và tiêu chí kiểm thử.
3. Sửa source tối thiểu, bảo toàn chức năng cũ; không cập nhật dependencies ngoài phạm vi.
4. Chạy kiểm thử phù hợp, đồng bộ version app/installer và lockfiles. Ghi rõ PASS/FAIL/SKIP, runtime chưa chạy.
5. Kiểm tra source inventory và manifest theo byte chính xác. `.gitattributes` giữ nguyên byte, tránh CRLF/LF bị đổi khi stage/checkout; không renormalize build inputs tùy tiện.
6. Build release candidate khi build inputs đổi hoặc chưa có binary phù hợp. Backup/hash inputs trước build; không rebuild vì Git metadata hoặc docs không tham gia build.
7. Ký updater qua secure prompt hoặc signing environment được bảo vệ. Không lưu passphrase, không đổi key; xác minh chữ ký với public key cấu hình. Binary/signature hợp lệ được giữ nguyên.
8. Kiểm thử installer, portable, nâng cấp và các kịch bản Windows đã thống nhất. Phân biệt artifact validation với runtime/online OTA acceptance.
9. Backup source, trạng thái Git chưa commit và artifacts; xác minh checksum và rollback. Safety ref không thay thế backup dữ liệu chưa commit.
10. Final Git Audit: staged/unstaged/untracked/ignored/tracked-but-ignored, history, remote, secret, file lớn, required source và release metadata.
11. Review allowlist file stage; source repository chỉ chứa source/config/lock/assets/docs hợp lệ. Release assets và local reports ở ngoài Git.
12. Xác định quyền người dùng đã cấp cho tập source và hành động tiếp theo. Yêu cầu thực hiện push code bao gồm các bước audit/stage/commit/push trong đúng phạm vi nếu kiểm tra đạt; preparation hoặc audit đơn thuần không cho phép push/publish.
13. Khi được phép, stage có chọn lọc từng path, kiểm tra staged diff/secret/manifest rồi commit. Kiểm tra manifest trên tập commit dự kiến với index tạm nếu cần, không stage index thật khi chưa được phép.
14. Kiểm lại remote main, ancestry và GitHub Actions trước push. Mặc định push fast-forward trực tiếp vào `main`, đúng một ref và không tự kèm tags; không force-push, `--all`, `--mirror` hoặc toàn bộ refs. Nếu remote thay đổi bất ngờ, conflict, policy yêu cầu PR hoặc có build/publish ngoài ý muốn, dừng và báo cáo.
15. Sau push được phép, xác minh local/remote main cùng commit, upstream đúng và working tree sạch. Nếu cần đổi tên local branch thành `main`, chỉ làm khi an toàn; local main đã tồn tại và khác lịch sử thì dừng, không xóa/ghi đè. Không tự tạo branch phụ/PR, không rewrite lịch sử public. Xác minh commit cuối và source/binary pairing.
16. Khi được phép, tạo release tag trên đúng commit phát hành; không tag local backup history.
17. Khi được phép, tạo GitHub Release và upload đúng 6 file đã chốt hash theo Mục 6; dùng notes song ngữ làm Release body. Public checksum chỉ liệt kê 5 file upload khác; không kèm báo cáo AI, đường dẫn cá nhân hoặc notes nội bộ.
18. Xác minh online assets, URL, SHA-256, updater signature và OTA thực tế. Không báo OTA PASS chỉ từ installer cục bộ.
19. Kiểm tra lại branch/upstream/status sau phát hành, bảo toàn candidate đã duyệt và chuẩn bị phiên bản tiếp theo trên ancestry public mới nhất.

### Chính sách asset và preparation

- GitHub repository: application/installer source (gồm `installer-app/src-tauri/src/payload.rs`), tests, scripts, cấu hình, lockfiles, manifest, AGENTS/README/workflow, LICENSE/NOTICE và branding hợp lệ. Public updater key trong cấu hình được giữ công khai.
- GitHub Releases: đúng 6 file upload theo Mục 6 và 2 archive source do GitHub tạo. `notes.md` chỉ làm Release body, corresponding-source ZIP thủ công giữ local/backup; chỉ loại ZIP thủ công khỏi upload khi gate archive tự động của đúng release commit đã PASS. `latest.json` giữ đúng version, URL, platform keys và signature hợp lệ.
- Local only: `docs/chat/`, `scratch/`, build cache/dependencies/dist, review/candidate/preparation folders, rollback inventories, báo cáo kỹ thuật từng phiên, safety refs và history local cũ. Giữ trên đĩa, không xóa.
- Never publish: private signing key, passphrase, credentials, tokens, passwords, private certificates và dữ liệu cá nhân. Ignore không thay thế kiểm tra nội dung.
- Finalization không gọi production build: tạo manifest/source ZIP bằng source-only tooling; copy có kiểm hash binary/`.sig` không đổi sang thư mục preparation nhỏ; cập nhật notes/latest/checksum; kiểm đầy đủ trước duyệt.
- Nếu build input không chứng minh được là không đổi, dừng báo cáo trước, không tự rebuild. Tài liệu public chỉ dùng relative paths hoặc biến môi trường; đường dẫn/tài khoản/backup cá nhân chỉ lưu local.
- Các bước Git và release cần đúng phạm vi quyền đã cấp theo Mục 5; yêu cầu push code không cho phép tag/publish. Preparation đơn thuần không tự cho phép push. Nếu branch protection yêu cầu PR, dừng để báo cáo thay vì tự mở hoặc vượt qua PR.
- Các ngoại lệ lịch sử đã được chấp nhận chỉ có hiệu lực cho phạm vi/checkpoint đó; lỗi, dữ liệu riêng tư hoặc whitespace mới phải được kiểm và xử lý riêng. Không tự xóa file, cache hoặc backup để vượt kiểm tra.

## 6. Chuẩn Release Notes và bộ Assets cho mọi phiên bản

### 6.1. Notes song ngữ từ thay đổi thực tế

- Đối chiếu source/tag và nội dung Release trước đó. Viết tiếng Việt trước, tiếng Anh sau, khoảng 3–6 bullet ngắn mỗi ngôn ngữ; hai phần tương đương về ý nghĩa và phạm vi. Không lặp tính năng đã có ở bản trước như tính năng mới.
- Chỉ nêu tính năng, sửa lỗi và cải thiện có bằng chứng source/kiểm chứng phù hợp. Không đưa Git Audit, báo cáo AI, backup, giai đoạn nội bộ, đường dẫn máy hoặc tuyên bố test/runtime chưa chạy vào notes.
- `docs/releases/v<version>.md` là bản notes được quản lý trong source; copy đúng nội dung sang `notes.md` local, `latest.json.notes` và Release body. Không upload notes thành asset riêng. Không tạo draft/Release trên GitHub khi mới được phép preparation.

### 6.2. Mẫu chuẩn: 6 upload và 2 source archives tự động

Dùng version tương ứng, upload đúng các file sau:

1. `latest.json`
2. `oryvia-<version>-portable-windows-x64.zip`
3. `Oryvia-Setup-<version>.exe`
4. `Oryvia_<version>_x64-setup.exe`
5. `Oryvia_<version>_x64-setup.exe.sig`
6. `SHA256SUMS.txt`

GitHub tự bổ sung **Source code (zip)** và **Source code (tar.gz)**, thành tổng 8 Assets hiển thị. `SHA256SUMS.txt` chứa đúng 5 file upload khác, không tự hash, không chứa notes, source ZIP local hoặc báo cáo nội bộ. Không upload nguyên thư mục output của release tooling nếu còn các file trung gian.

### 6.3. Gate corresponding source và bảo toàn dữ liệu

- Giữ corresponding-source ZIP thủ công trên máy và trong backup; kiểm hash các bản copy. Không xóa candidate/staging/cache cũ; tạo preparation/upload directory mới và tái sử dụng binary/signature đã kiểm. Tooling có thể sinh notes/source/checksum trung gian; phải chuẩn hóa bộ upload theo Mục 6.2 trước phát hành.
- Chỉ được bỏ source ZIP thủ công khỏi danh sách upload khi cả ZIP và TAR.GZ GitHub tạo cho **đúng commit phát hành** đã được kiểm: đủ source app/installer (gồm `payload.rs`), build scripts, configs/lockfiles, assets, LICENSE/NOTICE và manifest; đối chiếu từng path/hash sau khi bỏ root-folder prefix. Không chứa report riêng tư, credentials, cache hoặc generated payload ZIP.
- Kiểm uncompressed bytes/inventory thay vì đòi compressed archive bytes bất biến. Tuân thủ `.gitattributes`; không renormalize source để vượt manifest. Archive của main/commit cũ chỉ là kiểm baseline, không thay thế kiểm cuối sau commit/push/tag.
- Nếu tài liệu/notes tracked thay đổi, cập nhật manifest và source ZIP, chuẩn bị allowlist commit riêng theo quyền đã cấp. Nếu commit cuối chưa tồn tại hoặc chưa thể tải archive tự động tương ứng, đánh dấu gate pending, chưa báo publish-ready và không tự thêm/bớt assets hoặc publish để vượt gate. Giữ ZIP local làm phương án bảo toàn source.

### 6.4. Release metadata và quyền publish

- Chuẩn bị tag `v<version>`, title `Oryvia v<version>`, stable release (`prerelease=false`) và đặt Latest khi người dùng cho phép publish. Khóa đúng final commit, không dùng tree ID thay commit ID.
- Trước tạo tag/Release, kiểm lại tag/Release chưa tồn tại, kể cả draft với quyền đọc phù hợp; nếu chưa kiểm được phải ghi rõ SKIP/pending. Không sửa Release hoặc asset của phiên bản cũ.
- Xác minh version, URL updater, platform keys, signatures, public checksums, nguồn tương ứng và secret scan; phân biệt artifact verification với Windows runtime/UAC/uninstall/OTA acceptance. Mọi upload/tag/publish cần quyền riêng, preparation không tự cho phép các hành động này.
