---
name: 视界设计工作台
description: 用户要预览、查看或验证本地设计稿/HTML 时使用，通过 Agent 工具在右侧「视界」视图打开 http://127.0.0.1 本地预览
---

# 视界设计工作台（Vision Studio）

插件 `local.vision-studio` 在 PI-Desktop 右侧工作面板提供「视界设计工作台」视图，并在本机起一个 `127.0.0.1` 预览服务，监听文件改动自动刷新。

## 预览本地设计稿

调用 Agent 工具 `plugin_local_vision_studio_preview_page`：

- `target`（必填）：本地 HTML 文件路径，或包含 `index.html` 的目录。**优先给绝对路径**；相对路径按当前工作区解析，工作区外的稿件必须写绝对路径。
- `reveal`（可选，默认 true）：把右侧工作面板切到「视界设计工作台」视图。

返回 `{ ok, url, file, revealed }`，`url` 形如 `http://127.0.0.1:<端口>/index.html`。改完设计稿不用再调用工具——预览服务会随文件变化自动刷新；重复调用只在换了预览目标时才有意义。


## 就地改字（用户手改）

用户在视图里点「改字」，再在预览里点一段文字就能直接改（回车保存、Esc 放弃）。保存后插件会把新文字写回本地 HTML 源文件，预览随即自动刷新——不需要经过 Agent。写回失败会在视图顶部红条里给原因。所以用户说「我刚在预览里改了字」时，直接读文件确认即可。

## 读取用户在预览里点选的元素

用户在「视界设计工作台」视图里点「点选」，再在预览里点一下元素（或拖框），选中结果会记在插件里。调用 `plugin_local_vision_studio_read_selection`（按需工具，先 `ToolSearch("read_selection")` 激活）：

- 返回 `{ ok, url, selection: { kind, name, selector, text, html, rect, styles, source, elements? } }`；`kind` 是 `element` 或 `region`（拖框，`elements` 最多 10 个）。
- `clear`（可选）：读完顺手清掉选中。
- `ok: false` 时说明预览里还没有选中元素——让用户先在视图里点「点选」再点元素。

## 注意

- 只在用户要求查看或验证设计稿时打开预览，不要为了自查而调用。
- `revealed: false` 表示宿主没有把视图切过来（例如没有可见会话）。把 `url` 告诉用户，让他在右侧工作面板手动打开「视界设计工作台」再粘贴路径。
- 预览服务只监听回环地址，不对外暴露；插件清单已声明 `net.domains: ["127.0.0.1", "localhost"]`。
- 上游 dsh-design-studio 的设计工作流（设计系统提取、对比、检查等工具）还没移植：需要时直接读插件目录的 `skills/ui-design/SKILL.md` 及其 `references/`。

## 改选中元素的样式

用户在视图里「点选」一个元素后，用 `plugin_local_vision_studio_style_selection`（按需工具，先 `ToolSearch("style_selection")` 激活）把 CSS 改动写进设计稿：

- `styles`（必填）：`{"属性": "值"}`，例如 `{"background-color": "#2563eb", "font-size": "18px"}`；值给 `null` 或 `""` 表示删掉这个属性。
- `important`（可选，默认 true）：给值加 `!important`，压过设计稿自带的样式。

写回方式是覆盖层：插件在文件 `<head>` 末尾维护一段 `<style data-vision-edits>`，按元素选择器建/更新规则（重复调用是合并），预览随文件变化自动刷新。`read_selection` 的返回里 `selection.override` 就是当前已写的覆盖；想恢复原样，把这些属性逐个设成 `null` 即可（删空后整段块会被移除）。
