# 蓝小妹媒体库

桌宠使用的录音和图片按类别保存在 `packs/voice`、`packs/acapella`、`packs/accompaniment` 与 `packs/stickers`。同一台电脑上的私用录音、歌曲和图片保存在被 Git 忽略的 `packs/local` 中。开源版清单在 `manifest.json`，本机开源版清单在 `packs/local/public.json`，私用版清单在 `packs/local/private.json`。每个版本的分类、显示名称与播放列表另存于各自的 `%APPDATA%` 数据目录。

从缓存或录屏标记导出的片段，默认属于公开素材。标记工具导出的文件放在 `workspace/incoming/voice/`。运行 `node scripts/import-voices.mjs` 会按已有歌曲标签延续分类，新歌曲按时长归入伴奏歌曲，新语音归入常用语音，并更新公开清单、两版本机列表和公开素材包。需要私用时请单独注明并放到 `packs/local`。

音频支持 MP3、WAV、OGG、M4A。普通语音每条最多 30 MiB，歌曲每首最多 500 MiB。直接将歌曲拖入音乐页会写入本机私用目录；需要公开的导出片段请使用上面的导入流程。

新增表情包放入 `packs/stickers/media` 作为开源共享素材，或放入 `packs/local/stickers` 作为仅本机素材。应用会扫描目录并合并显示。表情包使用文件名作为 ID。重复文件会复用内容相同的媒体存储。

私用素材和 `packs/local/private.json` 不提交到公开仓库。`packs/*/media` 和 `packs/local` 中的媒体文件以硬链接共享 `library/files` 内容池，避免复制占用空间。只通过 `npm run prepare:media-packs` 更新公开分类清单，运行 `npm run package:media-packs` 可生成四类公开素材 ZIP。

标记网页或音频导入器的临时文件可放到 `workspace/incoming`，确认后再按类别加入素材库。`artifacts` 用于截图、图像工作稿和测试输出，不再作为正式媒体源。
