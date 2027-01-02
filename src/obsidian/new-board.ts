import { App, Modal, TFile, normalizePath, setIcon } from "obsidian";
import { newBoardNote } from "../core";

export const BOARD_ICON = "haoo-cardbox-new-board";
export const BOARD_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <path d="M46 8 15 17Q8 19 10 25L21 67" fill="none" stroke="currentColor" stroke-width="8" stroke-linecap="round"/>
  <path fill="currentColor" fill-rule="evenodd" stroke="none" d="M40 25H81Q92 25 92 36V81Q92 92 81 92H40Q29 92 29 81V36Q29 25 40 25Z
    M56 40H65V54H79V63H65V77H56V63H42V54H56Z"/>
</svg>`;

export async function createBoardFile(app: App): Promise<TFile | undefined> {
  const from = app.workspace.getActiveFile()?.path ?? "";
  const dir = app.fileManager.getNewFileParent(from).path;
  const pathFor = (name: string) => normalizePath(`${dir}/${name}.md`);
  const exists = (name: string) => !!app.vault.getAbstractFileByPath(pathFor(name));
  let suggested = "未命名画板";
  for (let i = 2; exists(suggested); i++) suggested = `未命名画板 ${i}`;

  const name = await new Promise<string | undefined>((resolve) => {
    new BoardNameModal(app, suggested, exists, resolve).open();
  });
  if (!name) return;
  return app.vault.create(pathFor(name), newBoardNote(name));
}

class BoardNameModal extends Modal {
  private name?: string;

  constructor(
    app: App,
    private suggested: string,
    private exists: (name: string) => boolean,
    private finish: (name?: string) => void,
  ) {
    super(app);
  }

  onOpen() {
    this.modalEl.addClass("sk-new-board");
    setIcon(this.titleEl.createSpan(), BOARD_ICON);
    this.titleEl.createSpan({ text: "新建画板" });
    this.modalEl.setAttribute("aria-label", "新建画板");

    const form = this.contentEl.createEl("form");
    const input = form.createEl("input", {
      type: "text", value: this.suggested, placeholder: "画板名称",
      attr: { "aria-label": "画板名称", autocomplete: "off" },
    });
    const error = form.createDiv({ cls: "sk-board-error", attr: { role: "alert" } });
    const actions = form.createDiv({ cls: "sk-board-actions" });
    actions.createEl("button", { attr: { type: "button" }, text: "取消" }).onclick = () => this.close();
    actions.createEl("button", { attr: { type: "submit" }, text: "创建" });

    input.oninput = () => {
      error.empty();
      input.removeAttribute("aria-invalid");
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      const name = input.value.trim().replace(/\.md$/iu, "").trim();
      let message = "";
      if (!name) message = "请输入画板名称。";
      else if (/^[.]|[.]$|[\\/:*?"<>|]/u.test(name)) message = "请去掉首尾的句点或文件名中的特殊符号。";
      else if (this.exists(name)) message = "当前文件夹已有同名文件，请换个名称。";
      if (message) {
        error.setText(message);
        input.setAttribute("aria-invalid", "true");
        input.focus();
        return;
      }
      this.name = name;
      this.close();
    };
    input.focus();
    input.select();
  }

  onClose() {
    this.finish(this.name);
    this.contentEl.empty();
  }
}
