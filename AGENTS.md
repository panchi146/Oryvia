> **Current project: Oryvia, maintained by Panchi146.** See [ORYVIA_README.md](docs/architecture/ORYVIA_README.md) and [NOTICE](NOTICE) for current identity and licensing.

# Oryvia (Nectar foundation) — AI Programming Guidelines & Operating Rules

> **Dành cho:** Tất cả các AI Coding Assistants (Google Antigravity, Gemini, Claude, Cursor, v.v.) làm việc trên codebase Nectar.  
> **Nguyên tắc cốt lõi:** Tuyệt đối không gây hồi quy (regression), không gây giật lag (CPU/RAM spikes), không chặn chuột các ứng dụng Windows khác, và bảo toàn chức năng cũ.

---

## 1. Quy tắc Khởi đầu & Tiếp cận Mã nguồn

Mọi AI Agent bắt buộc đọc `AGENTS.md` và tài liệu liên quan trước khi bắt đầu công việc, kể cả phiên chat mới. Xác minh trạng thái repository thực tế; không phụ thuộc vào lịch sử chat để suy ra quy tắc, quyền thực hiện hoặc checkpoint. Duy trì các quyết định kỹ thuật lâu dài trong tài liệu public phù hợp; hồ sơ riêng tư chỉ lưu local.

1. **Đọc `PROJECT_SPEC.md` trước tiên:**
   - Trước khi thực hiện nhiệm vụ lớn, refactor, hoặc sửa module chưa quen, bắt buộc đọc kỹ [PROJECT_SPEC.md](docs/development/PROJECT_SPEC.md) để nắm cấu trúc và các khu vực nhạy cảm.
2. **Kiểm tra code thực tế tại thời điểm hiện tại:**
   - Không suy đoán hoặc giả định dựa trên trí nhớ. Luôn dùng công cụ đọc code thực tế để xác minh kiểu dữ liệu, tên hàm, state và logic.
3. **Phạm vi tác động tối thiểu:**
   - Chỉ sửa đúng file cần thiết theo yêu cầu. Không format lại toàn bộ file hoặc refactor lan man.
4. **Bảo tồn tính toàn vẹn chức năng cũ:**
   - Tuyệt đối không xóa, thay thế hoặc làm hỏng các tính năng đang hoạt động.
   - Không tự ý thay đổi giá trị mặc định của các cài đặt cũ trong `useSettings.ts` hoặc `settings.json`.

---

## 2. Kỷ luật Git & An toàn Dữ liệu

1. **Không can thiệp Git khi chưa được người dùng cho phép:**
   - KHÔNG tự ý chạy các lệnh thay đổi lịch sử hoặc trạng thái Git: `git commit`, `git reset`, `git checkout`, `git switch`, `git merge`, `git rebase`, `git stash`, `git restore`.
   - Chỉ dẫn của người dùng cho phép các thao tác đúng phạm vi được xác định ở Mục 8 sau preflight và backup; không tự mở rộng sang thay đổi ngoài yêu cầu hoặc publish Release.
   - Giữ nguyên các mốc commit Backup hiện có (`Backup 01` đến `Backup 20`...).
2. **Không chạy lệnh phá hủy dữ liệu:**
   - Nghiêm cấm chạy các lệnh xóa file diện rộng (`rm -rf`, `Remove-Item -Recurse -Force`, `git clean -fd`) khi chưa có lệnh rõ ràng từ người dùng.
3. **Bảo vệ file nhạy cảm và file ngoài luồng:**
   - Không ghi mật khẩu, token hay API keys vào file cấu hình hay tài liệu.
   - Không can thiệp vào các file untracked có sẵn trong working tree (ví dụ: `src (2).zip`).

---

## 3. Quy chuẩn Hiệu năng & Dynamic Island

1. **Chống lag & Giảm tải CPU/RAM:**
   - **Tránh IPC dư thừa:** Tuyệt đối không gọi `invoke()` trong thân render chính của component. Chỉ gọi trong event handler hoặc `useEffect` có dependency rõ ràng.
   - **Tránh trùng lặp Listener:** Mọi `listen()` của Tauri phải được unlisten khi component unmount. Luôn tham khảo mẫu dùng `useRef` trong `useSettingsSync.ts`.
   - **Tối ưu hóa i18n:** Luôn dùng `useI18n()` từ `src/i18n/index.ts` (zero-IPC qua `useSyncExternalStore`). Tuyệt đối không đưa IPC vào luồng đọc ngôn ngữ.
   - **Throttle sự kiện:** Các sự kiện chuột, resize, scroll liên tục bắt buộc dùng `useTrailingThrottle` hoặc `requestAnimationFrame` và chỉ gửi IPC khi dữ liệu thực sự thay đổi.
2. **Bảo toàn cơ chế Click-Through Windows:**
   - Vùng trong suốt của cửa sổ `main` (`1920x420`) bắt buộc phải duy trì cờ `set_ignore_cursor_events: true`.
   - Mọi thay đổi vị trí/kích thước Dynamic Island phải gửi tọa độ cho Rust qua `update_notch_rect`.
   - **CẢNH BÁO:** Không bao giờ thêm thẻ HTML toàn màn hình có `pointer-events: auto` vào cửa sổ `main` vì sẽ chặn sạch chuột của các app Windows phía sau!
3. **Bảo toàn tương tác người dùng:**
   - Giữ nguyên luồng xử lý: Hover (trì hoãn theo delay), Click (mở rộng tức thì), Soft Bounce (khi tắt expand on hover), và Wheel (chuyển chế độ).
   - Khi chỉnh sửa `handleWheel`, bắt buộc bảo toàn điều kiện loại trừ: `target.closest('.cal-scroll')` và `target.closest('.shortcuts-scroll-area')`.
4. **Không nhầm lẫn thí nghiệm cũ:**
   - Kiến trúc Dynamic Island ổn định hiện tại dùng CSS/Framer Motion border-radius. Không thêm lại các thử nghiệm SVG góc lõm (SVG ear corners) đã bị loại bỏ vì gây lỗi đồ họa và giật lag.

---

## 4. Quy chuẩn Giao diện & Đa ngôn ngữ (i18n)

1. **Bắt buộc hỗ trợ song ngữ (English & Tiếng Việt):**
   - Mọi chuỗi hiển thị mới (nút bấm, nhãn, tooltip, thông báo lỗi, tiêu đề) BẮT BUỘC phải khai báo key trong `src/i18n/translations.ts` cho cả `en` và `vi`.
   - Không được hardcode chuỗi ký tự hiển thị trực tiếp trong JSX/TSX.
2. **Đồng bộ ngôn ngữ thiết kế:**
   - Tái sử dụng CSS variables trong `src/theme.ts` (`--nectar-bg`, `--nectar-accent`, `--nectar-text`, `--nectar-border`).
   - Tuân thủ phong cách kính mờ (Soft Light Glass) và ambient glow đồng bộ.

---

## 5. Quy chuẩn Viết Code & Dọn dẹp Tài nguyên

1. **Cleanup đầy đủ mọi tài nguyên:**
   - Mọi `setTimeout`, `setInterval`, `requestAnimationFrame`, `window.addEventListener`, và `listen` PHẢI có cleanup trong `useEffect`.
2. **Tái sử dụng code & Thư viện:**
   - Ưu tiên dùng các thư viện đã có trong `package.json` (`framer-motion`, `@dnd-kit`, `lucide-react`). Không cài thêm dependency nếu không thực sự cần thiết.
3. **Bảo tồn comments kỹ thuật:**
   - Giữ nguyên các comment giải thích kiến trúc hoặc mục đích logic cũ trong code.

---

## 6. Quy trình Báo cáo & Kiểm tra

1. **Kiểm tra biên dịch:**
   - Chạy `bun run tsc --noEmit` sau khi sửa code frontend để đảm bảo không có lỗi kiểu TypeScript.
2. **Không sửa mã nguồn khi chỉ được yêu cầu khảo sát hoặc viết tài liệu:**
   - Nếu phát hiện lỗi trong quá trình đọc code, chỉ ghi nhận vào báo cáo, KHÔNG tự ý sửa mã nguồn ứng dụng.
3. **Cấu trúc báo cáo chuẩn:**
   - **Danh sách file đã sửa:** Kèm đường dẫn chính xác.
   - **Lý do sửa:** Giải thích ngắn gọn mục đích kỹ thuật.
   - **Rủi ro tiềm ẩn (nếu có):** Nêu rõ các module liên quan có khả năng bị ảnh hưởng.
   - **Các bước kiểm thử đề xuất cho người dùng:** Hướng dẫn ngắn gọn cách kiểm tra trên ứng dụng thực tế.

---

## 7. Kỷ luật Nhật ký Kỹ thuật & Quản trị Lỗi (Issue Logging)

1. **Bắt buộc tra cứu tài liệu trước khi sửa lỗi:**
   - Trước mỗi tác vụ sửa lỗi (đặc biệt là Dynamic Island, Dock, Overlays và Animation), AI BẮT BUỘC phải đọc kỹ cả [PROJECT_SPEC.md](docs/development/PROJECT_SPEC.md) và các sự cố liên quan trong [docs/ISSUE_LOG.md](docs/ISSUE_LOG.md).
   - Xem kỹ danh sách các giải pháp đã thử nhưng thất bại trong nhật ký để tuyệt đối không lặp lại sai lầm cũ.
2. **Cập nhật nhật ký sau mỗi kết quả kiểm thử quan trọng:**
   - Khi một thử nghiệm mang lại kết quả (dù thành công hay thất bại), phải cập nhật kịp thời vào `docs/ISSUE_LOG.md`.
   - Nhật ký phải được lưu trực tiếp trong thư mục dự án Nectar (`docs/ISSUE_LOG.md`), không chỉ nằm trong nội dung cuộc trò chuyện ngắn hạn.
3. **Phân tách rạch ròi giả thuyết và kết luận:**
   - Luôn phân biệt rõ ràng: "Nguyên nhân đã xác nhận bằng thực nghiệm" và "Giả thuyết đang điều tra".
   - Nghiêm cấm ghi nhận giả thuyết thành kết luận chắc chắn. Không suy diễn hoặc tự tạo snapshot khi chưa có dữ liệu đo kiểm thực tế.
4. **Kỷ luật đánh giá trạng thái sửa lỗi:**
   - TUYỆT ĐỐI KHÔNG tự động tuyên bố đã sửa xong hoặc đánh dấu `Verified Fixed` nếu chưa có kiểm thử thực tế từ người dùng.
   - KHÔNG tự đánh dấu toàn bộ sự cố là `Verified Fixed` nếu chỉ một phần đã được kiểm thử thành công (phải ghi rõ trạng thái `Partially Resolved` kèm phạm vi đã kiểm chứng).
   - Khi người dùng xác nhận bản sửa thành công: Cập nhật trạng thái và ghi rõ phạm vi kiểm thử trong `docs/ISSUE_LOG.md`.
   - Khi một bản sửa thất bại: Lưu lại giải pháp đã thử cùng lý do thất bại để cảnh báo các lần sửa sau.
5. **Đồng bộ hóa kiến trúc:**
   - Khi một thay đổi kiến trúc hoặc luồng render/state đã được kiểm chứng và xác nhận thành công, AI có trách nhiệm cập nhật ngay vào [PROJECT_SPEC.md](docs/development/PROJECT_SPEC.md) để đảm bảo tài liệu luôn phản ánh đúng hệ thống thực tế.

---

## 8. Git safety trước mỗi phiên bản

- Trước mỗi tác vụ phát triển hoặc push, kiểm tra Git status, branch, HEAD, upstream và fetch/push remote; kiểm tra staged, unstaged, untracked và tracked-but-ignored files.
- Mặc định làm việc trên `main` và push fast-forward trực tiếp vào remote `main` khi được phép. Không tự tạo branch phụ hoặc PR nếu remote policy không yêu cầu; không tự đổi branch nếu có nguy cơ mất hoặc ghi đè dữ liệu.
- Yêu cầu thực hiện “push code” của người dùng cho phép audit, selective stage, commit và push đúng phạm vi thay đổi được yêu cầu nếu mọi kiểm tra đạt. Yêu cầu chỉ kiểm tra hoặc chuẩn bị push không phải quyền push. Quyền này không cho phép force-push, sửa lịch sử hoặc vượt qua hook/policy.
- Nếu remote thay đổi bất ngờ, có conflict hoặc branch protection yêu cầu PR, dừng và báo cáo; không tự reset, merge, rebase, tạo PR hoặc thử cách vượt policy.
- Trước push phải kiểm version, tests phù hợp, manifest, secret scan, staged diff và GitHub Actions; dừng nếu push kích hoạt build/publish ngoài ý muốn. Push source không đồng nghĩa với tạo tag hoặc publish Release.
- Trước phiên bản mới, xác minh đồng bộ với remote và ancestry; không tự đổi remote, tạo lại repository hoặc sửa lịch sử.
- Không force-push, merge unrelated histories, `reset --hard`, `git clean`, hoặc stage hàng loạt thiếu kiểm soát.
- Chỉ stage danh sách đường dẫn đã được duyệt; kiểm tra staged diff trước commit. Commit và push phải được người dùng cho phép.
- Chỉ push branch được duyệt; không push `--all`, `--mirror`, toàn bộ refs hoặc tags. Safety refs và history local cũ chỉ giữ local.

## 9. Bảo toàn dữ liệu và rollback

- Không tự xóa file người dùng, build cache hoặc backup; không di chuyển dự án, tạo worktree/clone hay bản sao lớn nếu chưa được cho phép.
- Trước thay đổi quan trọng: backup phù hợp phạm vi, lưu branch/HEAD/refs/index/status và inventory SHA-256; xác minh khả năng phục hồi trước thao tác.
- Git ref chỉ bảo toàn commit; dữ liệu chưa commit cần backup riêng. Có kế hoạch rollback, không tự rollback khi chưa có sự cố hoặc yêu cầu.
- Thông tin riêng của máy, đường dẫn backup, tên tài khoản hệ điều hành và biên bản AI chỉ lưu trong tài liệu local đã ignore, thông thường `docs/chat/`.

## 10. Bảo mật trước commit và release

- Không đưa private signing key, passphrase, credentials, token, password, private certificate hoặc dữ liệu cá nhân vào Git, source ZIP hay release assets.
- Không đọc/hiển thị nội dung private key khi không cần; không đưa passphrase vào chat, log, file hoặc command line.
- Quét secret theo đường dẫn lẫn nội dung trước commit/phát hành; không in giá trị secret. Nếu phát hiện secret trong history, dừng và báo cáo, không tự sửa history.
- Public verification key trong cấu hình được phép công khai; không nhầm với private key và không tự đổi key.
- Ignore không tự untrack file. Báo cáo chính xác tracked-but-ignored paths để duyệt xử lý; không xóa file vật lý.

## 11. Build và release

- Kiểm tra đồng bộ version, dependency lockfiles, source inventory và manifest; chạy kiểm thử phù hợp trước release.
- Chỉ tái sử dụng binary khi có bằng chứng build inputs không đổi và artifact/hash phù hợp; giữ candidate gốc để đối chiếu.
- Không rebuild chỉ vì thay đổi Git metadata hoặc tài liệu không tham gia build. Kiểm tra build scripts/includes/resources để xác định phạm vi; nếu không chứng minh được, dừng và báo cáo.
- Không ký lại nếu binary và chữ ký hiện tại còn hợp lệ; kiểm tra updater signature và SHA-256, không đổi signing key khi chưa có yêu cầu.
- Phân biệt Git source, local/cache/report và GitHub Release assets. Source archive cần đầy đủ source installer, gồm `payload.rs`, nhưng loại payload ZIP sinh tự động.
- Manifest hash byte chính xác; tuân thủ `.gitattributes`, không renormalize build inputs tùy tiện. Source/docs thay đổi cần manifest/source ZIP/checksum mới trong thư mục preparation riêng, không ghi đè candidate đã nghiệm thu.
- Bắt buộc Final Git Audit và duyệt danh sách stage. Người dùng duyệt trước publish; tên candidate hoặc artifact verification không thay thế nghiệm thu runtime.
- Quy trình lâu dài nằm trong `docs/RELEASE_WORKFLOW.md`; duy trì tài liệu cho các phiên bản tiếp theo. Ngoại lệ đã duyệt chỉ áp dụng cho phạm vi/checkpoint tương ứng, không tự động áp dụng cho lỗi, whitespace hoặc dữ liệu riêng tư mới.

### Chuẩn Release Notes và bộ assets

- Release Notes phải có tiếng Việt trước, tiếng Anh sau, mỗi ngôn ngữ khoảng 3–6 đầu mục ngắn và tương đương nội dung. Đối chiếu tag/source và Release trước đó; chỉ mô tả thay đổi thực tế, không đưa audit, báo cáo AI, backup, quy trình nội bộ, đường dẫn cá nhân hoặc kết quả chưa xác minh vào notes.
- Đồng bộ nội dung `notes.md`, `latest.json.notes` và mô tả Release. Giữ notes local làm Release body, không upload `notes.md` riêng.
- Mẫu chuẩn gồm đúng 6 file upload theo version tương ứng: `latest.json`, `oryvia-<version>-portable-windows-x64.zip`, `Oryvia-Setup-<version>.exe`, `Oryvia_<version>_x64-setup.exe`, file `.sig` tương ứng và `SHA256SUMS.txt`. GitHub bổ sung Source code ZIP/TAR.GZ thành tổng 8 Assets; checksum public chỉ liệt kê 5 file upload khác.
- Luôn giữ corresponding-source ZIP local và trong backup đã kiểm hash. Chỉ bỏ source ZIP thủ công khỏi danh sách upload sau khi xác minh cả archive ZIP/TAR.GZ tự động của đúng commit phát hành đủ source/build scripts/LICENSE/NOTICE và khớp manifest. Archive của commit cũ không chứng minh cho source mới; nếu chưa kiểm được, giữ gate pending và không publish. Chi tiết ở `docs/RELEASE_WORKFLOW.md`.

## 12. Kỷ luật bàn giao

- Liệt kê file sửa, file mới, file loại trừ, tests PASS/FAIL/SKIP, rủi ro và blocker.
- Phân biệt kiểm tra source/artifact với Windows install/UAC/uninstall/OTA runtime; không tuyên bố chạy test chưa thực hiện.
- Không tự chuyển giai đoạn, stage, commit, push, tag hoặc publish ngoài phạm vi được duyệt. Kết thúc preparation bằng Git status và báo cáo reviewable.
- Tài liệu public phải portable: dùng đường dẫn tương đối/biến môi trường, không hardcode tài khoản hoặc vị trí backup cá nhân.
