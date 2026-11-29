"""Exercise the real student/supervisor flow using synthetic data."""

import argparse
import re
import tempfile
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import urlparse
from uuid import uuid4
from xml.etree import ElementTree
from zipfile import ZipFile

from playwright.sync_api import Browser, Locator, Page, expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "backend/tests/fixtures/synthetic-import.docx"
DEMO_TEXT = (
    "В выдуманной лаборатории собрали механический календарь. "
    "Устройство отмечает дни деревянными фишками. Для демонстрации сравнили размер лотков, "
    "записали наблюдения и подготовили описание поведения механизма. "
    "Этот синтетический абзац используется только для проверки учебного кабинета."
)


def synthetic_docx(target: Path, final_text: str) -> None:
    with ZipFile(FIXTURE) as source, ZipFile(target, "w") as output:
        for entry in source.infolist():
            data = source.read(entry)
            if entry.filename == "word/document.xml":
                data = data.replace("Конец документа".encode(), final_text.encode())
            output.writestr(entry, data)


def login(page: Page, base: str, email: str, password: str) -> None:
    page.goto(f"{base}/login")
    page.get_by_label("Электронная почта").fill(email)
    page.get_by_label("Пароль", exact=True).fill(password)
    page.get_by_role("button", name="Войти", exact=True).click()
    expect(page.get_by_role("banner").get_by_role("navigation")).to_be_visible()


def upload(page: Page, source: Path) -> None:
    page.get_by_label("Файл DOCX").set_input_files(source)
    page.get_by_label("Заменить рабочий документ", exact=False).check()
    page.get_by_role("button", name="Загрузить DOCX").click()
    expect(page.get_by_text("Загружена версия", exact=False)).to_be_visible()


def check_formatting(
    page: Page, source: Path, directory: Path, pdf: bool, template: str
) -> None:
    work_url = page.url
    base = work_url.split("/works/")[0]
    thesis_id = urlparse(work_url).path.split("/")[-1]
    path = f"{base}/api/v1"
    current = page.request.get(f"{path}/theses/{thesis_id}/document").json()
    document = f"{path}/documents/{current['id']}"
    csrf = {"X-CSRF-Protection": "1"}

    history = page.get_by_role("heading", name="История импорта DOCX").locator(
        "xpath=ancestor::section"
    )
    history.get_by_text("Предупреждения (", exact=False).first.click()
    expect(
        history.get_by_text(
            "Верхние колонтитулы остались в оригинале", exact=False
        ).first
    ).to_be_visible()
    with page.expect_download() as original:
        history.get_by_role("link", name="Скачать исходный DOCX").first.click()
    assert original.value.path().read_bytes() == source.read_bytes()

    # Seed a manual override that the semantic editing toolbar cannot create.
    lease = page.request.post(f"{document}/edit-lease", headers=csrf)
    assert lease.ok, lease.text()
    headers = {**csrf, "X-Edit-Lease": lease.json()["lease_id"]}
    current["content"]["root"]["children"][0]["indent"] = 1
    saved = page.request.put(
        document,
        headers=headers,
        data={
            "content": current["content"],
            "schema_version": current["schema_version"],
            "template_version_id": current["template_version_id"],
            "expected_revision": current["revision"],
        },
    )
    assert saved.ok, saved.text()
    snapshot = page.request.post(
        f"{document}/versions",
        headers=headers,
        data={"expected_revision": saved.json()["revision"]},
    )
    assert snapshot.ok, snapshot.text()
    previous = snapshot.json()
    assert page.request.delete(f"{document}/edit-lease", headers=headers).ok

    page.reload()
    page.get_by_text("Проверка сохранённой версии", exact=True).click()
    page.get_by_role("button", name="Проверить оформление").click()
    expect(page.get_by_text("Блок 1. Ручной отступ")).to_be_visible()
    page.get_by_text("Выбрать шаблон", exact=True).click()
    page.get_by_label("Шаблон оформления").select_option(label=template)
    page.get_by_label("Версия шаблона").select_option(label="Версия №2")
    apply = page.get_by_role("button", name="Применить оформление")
    expect(apply).to_be_disabled()
    page.get_by_label("Применить выбранный шаблон", exact=False).check()
    with page.expect_response(
        lambda response: response.url.endswith("/apply-formatting")
    ) as applied:
        apply.click()
    assert applied.value.ok, applied.value.text()
    result = applied.value.json()
    version = result["version"]
    assert result["corrected_issues"] == 1
    assert version["template_version_id"] != previous["template_version_id"]
    unchanged = page.request.get(f"{path}/document-versions/{previous['id']}").json()
    assert unchanged == previous
    expect(page.get_by_text("Оформление применено.", exact=False)).to_be_visible()
    page.screenshot(path=directory / "formatting-student.png", full_page=True)
    viewport = page.viewport_size
    assert viewport is not None
    page.set_viewport_size({"width": 390, "height": 844})
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.screenshot(path=directory / "formatting-student-mobile.png", full_page=True)
    page.set_viewport_size(viewport)
    page.get_by_role("link", name="Посмотреть в редакторе").click()
    editor = page.get_by_role("textbox", name="Текст ВКР")
    expect(editor).to_have_attribute("contenteditable", "true")
    assert (
        editor.evaluate(
            "el => getComputedStyle(el).getPropertyValue('--sheet-width').trim()"
        )
        == "297mm"
    )
    assert (
        editor.evaluate(
            "el => getComputedStyle(el).getPropertyValue('--margin-left').trim()"
        )
        == "42mm"
    )
    assert (
        editor.evaluate(
            "el => getComputedStyle(el).getPropertyValue('--body-size').trim()"
        )
        == "17.5pt"
    )
    page.screenshot(path=directory / "formatting-editor.png", full_page=True)
    with page.expect_response(
        lambda response: (
            response.url.endswith("/edit-lease") and response.request.method == "DELETE"
        )
    ) as released:
        page.get_by_role("link", name="К работе").click()
    assert released.value.status == 204

    namespace = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    for item, orientation in [(previous, "portrait"), (version, "landscape")]:
        page.goto(f"{work_url}/versions/{item['id']}")
        exports = f"{path}/document-versions/{item['id']}/exports"
        with page.expect_response(exports) as response, page.expect_download() as docx:
            page.get_by_role("button", name="Скачать DOCX", exact=True).click()
        assert (
            response.value.headers["x-template-version"] == item["template_version_id"]
        )
        with ZipFile(docx.value.path()) as package:
            root = ElementTree.fromstring(package.read("word/document.xml"))
            size = root.find(f".//{namespace}pgSz")
            assert (
                size is not None
                and size.get(f"{namespace}orient", "portrait") == orientation
            )
            styles = ElementTree.fromstring(package.read("word/styles.xml"))
            normal = styles.find(f"./{namespace}style[@{namespace}styleId='Normal']")
            assert normal is not None
            font_size = normal.find(f"./{namespace}rPr/{namespace}sz")
            assert font_size is not None
            assert font_size.get(f"{namespace}val") == (
                "35" if orientation == "landscape" else "28"
            )
            if orientation == "landscape":
                margins = root.find(f".//{namespace}pgMar")
                assert margins is not None
                assert int(margins.get(f"{namespace}left", "0")) == round(
                    42 * 1440 / 25.4
                )
        if pdf:
            with (
                page.expect_response(exports, timeout=90_000) as response,
                page.expect_download(timeout=90_000) as exported_pdf,
            ):
                page.get_by_role("button", name="Скачать PDF", exact=True).click()
            assert (
                response.value.headers["x-template-version"]
                == item["template_version_id"]
            )
            pdf_path = directory / f"formatting-{orientation}.pdf"
            exported_pdf.value.save_as(pdf_path)
            content = pdf_path.read_bytes()
            assert content.startswith(b"%PDF")
            media_box = re.search(
                rb"/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]", content
            )
            assert media_box is not None
            assert (float(media_box[1]) > float(media_box[2])) == (
                orientation == "landscape"
            )
    page.goto(work_url)
    print(
        "Template publication and application, A4, import warnings, sources and pinned exports verified"
    )


def place_caret_at_end(block: Locator) -> None:
    block.evaluate("""node => {
        node.closest('[contenteditable]').focus();
        const range = document.createRange();
        range.selectNodeContents(node);
        range.collapse(false);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
    }""")


def check_editor(page: Page, base: str, directory: Path) -> None:
    work_url = page.url
    thesis_id = urlparse(work_url).path.split("/")[-1]
    document_path = f"{base}/api/v1/theses/{thesis_id}/document"
    document = page.request.get(document_path).json()
    path = f"{base}/api/v1/documents/{document['id']}"
    csrf = {"X-CSRF-Protection": "1"}
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    with page.expect_response(
        lambda response: (
            response.url == f"{path}/edit-lease" and response.request.method == "POST"
        )
    ) as first_lease:
        page.get_by_role("link", name="Редактор", exact=True).click()
    lease_id = first_lease.value.json()["lease_id"]
    root = page.get_by_role("textbox", name="Текст ВКР")
    position = page.get_by_test_id("page-position")
    saved = page.get_by_role("status").filter(has_text="Сохранено")
    expect(root).to_have_attribute("contenteditable", "true")
    expect(position).to_have_text("Лист 1 из 1")
    expect(root.locator("table")).to_be_visible()
    expect(root.locator("img").first).to_be_visible()
    outline = page.get_by_role("complementary", name="Оглавление")
    chapter = outline.get_by_role("button", name="Синтетическая ВКР", exact=True)
    chapter.click()
    expect(chapter).to_have_attribute("aria-current", "location")

    section_text = "Экспериментальный абзац. " * 150
    place_caret_at_end(root.locator(":scope > p").last)
    with page.expect_response(
        lambda response: response.url == path and response.request.method == "PUT"
    ) as first_save:
        page.keyboard.press("Enter")
        page.keyboard.insert_text(section_text)
    assert first_save.value.ok, first_save.value.text()
    paragraph = root.locator(":scope > p").last
    expect(paragraph).to_contain_text("Экспериментальный абзац.")
    expect(position).not_to_have_text("Лист 1 из 1")
    assert paragraph.evaluate("node => node.getClientRects().length") > 1
    expect(saved).to_be_visible()
    previous = page.get_by_role("button", name="Предыдущий лист")
    next_sheet = page.get_by_role("button", name="Следующий лист")
    visible_page = position.inner_text()
    (previous if previous.is_enabled() else next_sheet).click()
    expect(position).not_to_have_text(visible_page)
    page.screenshot(path=directory / "editor-pages.png", full_page=True)

    # Select one DOM range that spans multiple physical columns and remove it.
    selected_columns = paragraph.evaluate("""node => {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        const start = walker.nextNode();
        let last = start;
        while (walker.nextNode()) last = walker.currentNode;
        const range = document.createRange();
        range.setStart(start, 3);
        range.setEnd(last, last.length - 3);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
        return new Set([...range.getClientRects()].map(rect => Math.round(rect.left))).size;
    }""")
    assert selected_columns > 1
    page.keyboard.press("Backspace")
    expect(position).to_have_text("Лист 1 из 1")
    expect(saved).to_be_visible()
    page.get_by_role("button", name="Отменить", exact=True).click()
    expect(paragraph).to_contain_text(section_text[:500])
    expect(position).not_to_have_text("Лист 1 из 1")
    expect(saved).to_be_visible()

    second = page.context.new_page()
    second.goto(page.url)
    expect(second.get_by_role("button", name="Получить доступ")).to_be_visible()
    expect(second.get_by_role("textbox", name="Текст ВКР")).to_have_attribute(
        "contenteditable", "false"
    )
    second.close()

    # Simulate another writer on the real API after the editor loses its lease.
    released = page.request.delete(
        f"{path}/edit-lease", headers={**csrf, "X-Edit-Lease": lease_id}
    )
    assert released.status == 204, released.text()
    external = page.request.post(f"{path}/edit-lease", headers=csrf).json()
    external_headers = {**csrf, "X-Edit-Lease": external["lease_id"]}
    fresh = page.request.get(document_path).json()
    server_version = "Серверная редакция в другой вкладке"
    fresh["content"]["root"]["children"].append(
        {
            "type": "paragraph",
            "version": 1,
            "direction": None,
            "format": "",
            "indent": 0,
            "children": [
                {
                    "type": "text",
                    "text": server_version,
                    "version": 1,
                    "style": "",
                    "format": 0,
                    "mode": "normal",
                    "detail": 0,
                }
            ],
        }
    )
    written = page.request.put(
        path,
        headers=external_headers,
        data={
            "content": fresh["content"],
            "schema_version": fresh["schema_version"],
            "template_version_id": fresh["template_version_id"],
            "expected_revision": fresh["revision"],
        },
    )
    assert written.ok, written.text()
    assert (
        page.request.delete(f"{path}/edit-lease", headers=external_headers).status
        == 204
    )
    place_caret_at_end(paragraph)
    local_text = "Черновик после конфликта вкладок"
    page.keyboard.press("Enter")
    page.keyboard.insert_text(local_text)
    expect(page.get_by_text("Сохранение приостановлено", exact=True)).to_be_visible()
    page.get_by_role("button", name="Перечитать с сервера").click()
    expect(root).to_contain_text(server_version)
    expect(root).not_to_contain_text(local_text)
    page.get_by_role("button", name="Восстановить черновик").click()
    expect(root).to_contain_text(local_text)
    expect(saved).to_be_visible()

    page.get_by_role("button", name="Сохранить версию").click()
    version = page.get_by_role("link", name="версия №", exact=False).first
    expect(version).to_be_visible()
    version_url = version.get_attribute("href")
    assert version_url
    page.reload()
    expect(root).to_have_attribute("contenteditable", "true")
    expect(root).to_contain_text(local_text)

    place_caret_at_end(root.locator(":scope > p").last)
    page.keyboard.press("Enter")
    page.keyboard.insert_text("Добавлено в редакторе")
    page.get_by_label("Стиль блока").select_option("h2")
    expect(root.locator("h2").last).to_have_text("Добавлено в редакторе")
    page.get_by_role("button", name="Таблица", exact=True).click()
    expect(root.locator("table")).to_have_count(2)
    with ZipFile(FIXTURE) as fixture:
        image = fixture.read(
            next(name for name in fixture.namelist() if name.startswith("word/media/"))
        )
    with page.expect_file_chooser() as chooser:
        page.get_by_role("button", name="Изображение", exact=True).click()
    chooser.value.set_files(
        {"name": "figure.png", "mimeType": "image/png", "buffer": image}
    )
    expect(root.get_by_role("img", name="figure.png")).to_be_visible()
    expect(saved).to_be_visible()

    viewport = page.viewport_size
    page.set_viewport_size({"width": 390, "height": 844})
    page.get_by_label("Масштаб").select_option("fit")
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.screenshot(path=directory / "editor-mobile.png", full_page=True)
    if viewport:
        page.set_viewport_size(viewport)
    with page.expect_response(
        lambda response: (
            response.url == f"{path}/edit-lease" and response.request.method == "DELETE"
        )
    ):
        page.get_by_role("link", name="К работе").click()
    page.goto(base + version_url)
    page.get_by_text("Восстановить версию", exact=True).click()
    page.get_by_role("button", name="Подтвердить восстановление").click()
    expect(root).to_have_attribute("contenteditable", "true")
    expect(root).to_contain_text(local_text)
    expect(root).not_to_contain_text("Добавлено в редакторе")
    with page.expect_response(
        lambda response: (
            response.url == f"{path}/edit-lease" and response.request.method == "DELETE"
        )
    ):
        page.get_by_role("link", name="К работе").click()
    expect(page.get_by_role("link", name="Редактор", exact=True)).to_be_visible()
    assert not errors, errors


def accept(browser: Browser, args: argparse.Namespace, directory: Path) -> None:
    password = args.password_file.read_text().strip()
    suffix = uuid4().hex[:8]
    student_email = f"student-{suffix}@example.com"
    group = f"Учебная группа {suffix}"
    thesis = f"Синтетический календарь {suffix}"
    stage = "Описание механизма"
    remark = "Уточните, как сравнивались лотки."
    template = f"Оформление ВКР {suffix}" if args.formatting else "ГОСТ 7.32-2017"
    first_doc, second_doc = directory / "draft.docx", directory / "fixed.docx"
    synthetic_docx(first_doc, DEMO_TEXT)
    synthetic_docx(second_doc, f"{DEMO_TEXT} Исправление: измерения сделаны линейкой.")

    student_ctx = browser.new_context()
    user = student_ctx.new_page()
    user.goto(args.base)
    user.wait_for_load_state("networkidle")
    user.screenshot(path=directory / "login.png", full_page=True)
    user.get_by_role("link", name="Зарегистрироваться студенту").click()
    user.get_by_label("Фамилия", exact=True).fill("Демонстрационный")
    user.get_by_label("Имя", exact=True).fill("Студент")
    user.get_by_label("Учебная группа").fill("ТЕСТ-26")
    user.get_by_label("Электронная почта").fill(student_email)
    user.locator('input[autocomplete="new-password"]').first.fill(password)
    user.get_by_label("Повторите пароль").fill("Несовпадающий пароль")
    expect(user.get_by_text("Пароли не совпадают.")).to_be_visible()
    user.get_by_label("Показать пароль").check()
    expect(user.locator('input[autocomplete="new-password"]').first).to_have_attribute(
        "type", "text"
    )
    user.get_by_label("Повторите пароль").fill(password)
    user.get_by_label("Показать пароль").uncheck()
    user.get_by_role("button", name="Создать аккаунт").click()
    expect(user.get_by_text("Аккаунт создан", exact=False)).to_be_visible()
    login(user, args.base, student_email, password)
    expect(
        user.get_by_text("Руководитель ещё не назначил вам тему ВКР.")
    ).to_be_visible()
    expect(user).to_have_url(f"{args.base}/works")
    expect(user.get_by_role("navigation", name="Кабинет студента")).to_be_visible()

    account = user.get_by_label("Меню профиля")
    account.focus()
    account.press("Enter")
    expect(user.get_by_role("link", name="Мой профиль")).to_be_visible()
    account.press("Escape")
    expect(account).to_be_focused()
    account.click()
    user.get_by_role("link", name="Мой профиль").click()
    expect(
        user.get_by_role("main").get_by_text(student_email, exact=True)
    ).to_be_visible()
    expect(user.get_by_role("main").get_by_text("ТЕСТ-26", exact=True)).to_be_visible()
    expect(
        user.get_by_role("main").get_by_text("Демонстрационный Студент")
    ).to_be_visible()
    user.screenshot(path=directory / "profile.png")
    tabs = user.get_by_role("navigation", name="Разделы профиля")
    tabs.get_by_role("link", name="Безопасность").click()
    expect(user.get_by_role("heading", name="Пароль")).to_be_visible()
    tabs.get_by_role("link", name="Уведомления").click()
    expect(user.get_by_role("heading", name="Уведомления по почте")).to_be_visible()
    user.get_by_role("link", name="Моя ВКР").click()

    supervisor_ctx = browser.new_context()
    supervisor = supervisor_ctx.new_page()
    login(supervisor, args.base, args.supervisor, password)
    expect(supervisor).to_have_url(f"{args.base}/dashboard")
    supervisor_nav = supervisor.get_by_role("navigation", name="Кабинет руководителя")
    for tab in ("Главная", "Студенты", "Проверки", "Материалы"):
        expect(supervisor_nav.get_by_role("link", name=tab, exact=True)).to_be_visible()
    supervisor_nav.get_by_role("link", name="Студенты").click()
    supervisor.get_by_role("link", name="Добавить студента").click()
    supervisor.get_by_label("Название группы").fill(group)
    supervisor.get_by_role("button", name="Создать группу", exact=True).click()
    expect(supervisor.get_by_role("heading", name=group)).to_be_visible()
    supervisor.get_by_label("Имя или email").fill(student_email)
    supervisor.get_by_role("button", name="Найти студента").click()
    expect(supervisor.get_by_text(student_email)).to_be_visible()
    supervisor.get_by_role("button", name="Добавить", exact=True).click()
    supervisor.get_by_text("Назначить ВКР", exact=True).click()
    supervisor.get_by_label("Тема ВКР").fill(thesis)
    supervisor.get_by_label("Срок ВКР").fill(
        (date.today() + timedelta(days=180)).isoformat()
    )
    supervisor.get_by_role("button", name="Создать ВКР").click()
    expect(supervisor.get_by_role("heading", name=thesis)).to_be_visible()
    work_url = supervisor.url
    supervisor.get_by_label("Название этапа").fill(stage)
    supervisor.get_by_role("button", name="Добавить этап").click()
    expect(supervisor.get_by_role("heading", name=stage, exact=False)).to_be_visible()
    supervisor.get_by_role("button", name="Изменить этап").click()
    edit = supervisor.get_by_role("listitem").filter(
        has=supervisor.get_by_label("Название этапа", exact=True)
    )
    edit.get_by_label("Название этапа").fill(f"{stage} ВКР")
    edit.get_by_role("button", name="Сохранить этап").click()
    expect(
        supervisor.get_by_role("heading", name=f"{stage} ВКР", exact=False)
    ).to_be_visible()
    supervisor.get_by_role("link", name="Материалы").click()
    supervisor.get_by_label("Название шаблона").fill(template)
    supervisor.get_by_role("button", name="Добавить шаблон").click()
    expect(
        supervisor.get_by_text("Версия №1 доступна студентам вашей группы.")
    ).to_be_visible()
    if args.formatting:
        supervisor.get_by_label("Ориентация листа A4").select_option("landscape")
        supervisor.get_by_label("Левое поле, мм").fill("42")
        supervisor.get_by_text("Основной текст", exact=True).click()
        supervisor.get_by_role("group", name="Основной текст").get_by_label(
            "Размер шрифта, пт"
        ).fill("17.5")
        supervisor.screenshot(
            path=directory / "formatting-supervisor.png", full_page=True
        )
        supervisor.get_by_role("button", name="Сохранить новую версию").click()
        expect(
            supervisor.get_by_text("Версия №2 доступна студентам вашей группы.")
        ).to_be_visible()

    user.get_by_role("button", name="Проверить назначение").click()
    expect(user).to_have_url(work_url)
    user.goto(args.base)
    expect(user).to_have_url(work_url)
    expect(user.get_by_role("heading", name=thesis, exact=True)).to_be_visible()
    expect(user.get_by_role("navigation", name="Кабинет студента")).to_be_visible()
    user.get_by_label("Шаблон оформления").select_option(label=template)
    if args.formatting:
        user.get_by_label("Версия шаблона").select_option(label="Версия №1")
    user.get_by_role("button", name="Создать документ").click()
    upload(user, first_doc)
    if args.editor:
        check_editor(user, args.base, directory)
        upload(user, first_doc)
    if args.formatting:
        check_formatting(user, first_doc, directory, args.pdf, template)
    user.get_by_role("button", name="Отправить на проверку").click()
    expect(
        user.locator("li[data-status]").get_by_text("На проверке", exact=True)
    ).to_be_visible()
    user.screenshot(path=directory / "student.png", full_page=True)

    supervisor.goto(f"{args.base}/dashboard")
    expect(supervisor.get_by_role("link", name="Проверить").first).to_be_visible()
    supervisor.screenshot(path=directory / "supervisor-home.png", full_page=True)
    supervisor.get_by_role("link", name="Все студенты").click()
    supervisor.get_by_label("Поиск студентов").fill(suffix)
    row = supervisor.get_by_role("row").filter(has_text=thesis)
    expect(row).to_be_visible()
    supervisor.set_viewport_size({"width": 390, "height": 844})
    assert supervisor.evaluate("document.documentElement.scrollWidth === innerWidth")
    supervisor.screenshot(
        path=directory / "supervisor-students-mobile.png", full_page=True
    )
    supervisor.set_viewport_size({"width": 1440, "height": 900})
    supervisor.screenshot(path=directory / "supervisor-students.png", full_page=True)
    row.get_by_role("link").click()
    expect(supervisor).to_have_url(work_url)
    supervisor.get_by_role("navigation", name="Кабинет руководителя").get_by_role(
        "link", name="Проверки"
    ).click()
    work_path = urlparse(work_url).path
    queue_link = supervisor.locator(f'a[href^="{work_path}/versions/"]').filter(
        has_text="Проверить"
    )
    expect(queue_link).to_be_visible()
    supervisor.screenshot(path=directory / "supervisor-queue.png", full_page=True)
    queue_link.click()
    supervisor.get_by_role("link", name="К проверкам").click()
    queue_link.click()
    initial_url = supervisor.url
    excerpt = supervisor.get_by_text(DEMO_TEXT, exact=True)
    expect(excerpt).to_be_visible()
    phrase_start = DEMO_TEXT.index("лаборатории")
    phrase_end = phrase_start + len("лаборатории")

    def select_quote() -> None:
        excerpt.evaluate(
            """(node, [start, end]) => {
            const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode();
            const range = document.createRange();
            range.setStart(text, start);
            range.setEnd(text, end);
            const selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
        }""",
            [phrase_start, phrase_end],
        )

    select_quote()
    supervisor.get_by_role("button", name="Замечание к выделению").click()
    expect(supervisor.get_by_label("Текст замечания")).to_be_focused()
    supervisor.get_by_role("button", name="Отмена").click()
    expect(supervisor.get_by_label("Текст замечания")).to_be_hidden()
    select_quote()
    supervisor.get_by_role("button", name="Замечание к выделению").click()
    supervisor.get_by_label("Текст замечания").fill(remark)
    supervisor.get_by_role("button", name="Оставить замечание").click()
    expect(supervisor.get_by_text(remark, exact=True)).to_be_visible()
    expect(supervisor.get_by_text("лаборатории", exact=True).first).to_be_visible()
    assert supervisor.evaluate("document.documentElement.scrollWidth === innerWidth")
    supervisor.wait_for_function("""() => [...(CSS.highlights.get('review-quotes') ?? [])]
      .some(range => range.toString() === 'лаборатории')""")
    supervisor.screenshot(path=directory / "review.png", full_page=True)
    supervisor.set_viewport_size({"width": 390, "height": 844})
    assert supervisor.evaluate("document.documentElement.scrollWidth === innerWidth")
    supervisor.screenshot(
        path=directory / "supervisor-review-mobile.png", full_page=True
    )
    supervisor.set_viewport_size({"width": 1440, "height": 900})
    supervisor.get_by_role("button", name="Завершить проверку").click()
    supervisor.get_by_role("dialog").get_by_role("button", name="Отмена").click()
    expect(supervisor.get_by_role("dialog")).to_have_count(0)
    supervisor.get_by_role("button", name="Завершить проверку").click()
    supervisor.get_by_role("button", name="Отправить на доработку").click()
    expect(supervisor).to_have_url(f"{args.base}/checks")
    expect(queue_link).to_have_count(0)
    supervisor.get_by_role("link", name="На доработке", exact=True).click()
    returned = supervisor.locator(f'a[href^="{work_path}/versions/"]')
    expect(returned).to_be_visible()
    supervisor.screenshot(path=directory / "supervisor-revisions.png", full_page=True)
    supervisor.get_by_role("link", name="История", exact=True).click()
    returned.click()
    expect(supervisor).to_have_url(initial_url)
    expect(
        supervisor.locator("header").get_by_text("Требуются правки", exact=False)
    ).to_be_visible()
    expect(supervisor.get_by_role("button", name="Завершить проверку")).to_have_count(0)
    expect(supervisor.get_by_text("Написать замечание", exact=True)).to_have_count(0)

    user.reload()
    user.get_by_role("link", name="Открыть отправленную версию").click()
    expect(user.get_by_text(remark, exact=True)).to_be_visible()
    user.get_by_role("button", name="К цитате в версии").click()
    expect(user.locator("mark").get_by_text("лаборатории", exact=True)).to_be_visible()
    user.get_by_role("button", name="Отметить исправленным").click()
    expect(user.get_by_text(remark, exact=True)).to_have_count(0)
    user.get_by_label("Показать закрытые").check()
    expect(user.get_by_text("Закрыто", exact=True)).to_be_visible()
    user.get_by_role("link", name=thesis).click()
    upload(user, second_doc)
    user.get_by_role("button", name="Отправить на проверку").click()
    expect(
        user.locator("li[data-status]").get_by_text("На проверке", exact=True)
    ).to_be_visible()
    user.get_by_role("link", name="Открыть отправленную версию").click()
    final_url = user.url
    expect(user.get_by_text("Исправление: измерения", exact=False)).to_be_visible()
    thesis_id = urlparse(work_url).path.split("/")[-1]
    initial_id = urlparse(initial_url).path.split("/")[-1]
    final_id = urlparse(final_url).path.split("/")[-1]
    user.get_by_role("button", name="Сравнить версии").click()
    user.get_by_label("Исходная версия").select_option(value=initial_id)
    changes = user.get_by_role("list", name="Изменения текста по блокам")
    expect(changes.locator("ins").filter(has_text="Исправление")).to_be_visible()
    user.screenshot(path=directory / "comparison.png", full_page=True)
    original_size = user.viewport_size
    assert original_size is not None
    user.set_viewport_size({"width": 390, "height": 844})
    assert user.evaluate("document.documentElement.scrollWidth === innerWidth")
    user.screenshot(path=directory / "comparison-mobile.png", full_page=True)
    user.set_viewport_size(original_size)
    document = user.request.get(f"{args.base}/api/v1/theses/{thesis_id}/document")
    assert document.ok
    comparison = user.request.get(
        f"{args.base}/api/v1/documents/{document.json()['id']}/diff",
        params={"base": initial_id, "target": final_id},
    )
    assert comparison.ok
    assert any(
        change["kind"] == "changed"
        and "Исправление: измерения" in change["after"]["text"]
        for change in comparison.json()["changes"]
    )
    format_check = user.request.post(
        f"{args.base}/api/v1/document-versions/{final_id}/format-check",
        headers={"X-CSRF-Protection": "1"},
    )
    assert format_check.ok

    with user.expect_download() as download:
        user.get_by_role("button", name="Скачать DOCX").click()
    assert download.value.path().read_bytes().startswith(b"PK")
    if args.pdf:
        with user.expect_download(timeout=90_000) as pdf:
            user.get_by_role("button", name="Скачать PDF").click()
        assert pdf.value.path().read_bytes().startswith(b"%PDF")

    supervisor.goto(work_url)
    supervisor.get_by_role("link", name="Открыть проверку").click()
    expect(
        supervisor.get_by_text("Исправление: измерения", exact=False)
    ).to_be_visible()
    supervisor.get_by_role("button", name="Завершить проверку").click()
    supervisor.get_by_role("button", name="Зачесть раздел").click()
    expect(supervisor.get_by_text("Подтверждён", exact=True)).to_be_visible()
    expect(supervisor.get_by_role("list", name="План ВКР")).to_contain_text("Завершён")
    supervisor.goto(f"{args.base}/checks?tab=history")
    expect(supervisor.locator(f'a[href^="{work_path}/versions/"]')).to_have_count(2)
    supervisor.screenshot(path=directory / "supervisor-history.png", full_page=True)
    supervisor.goto(initial_url)
    expect(supervisor.get_by_text(DEMO_TEXT, exact=True)).to_be_visible()
    expect(supervisor.get_by_text("Исправление: измерения", exact=False)).to_have_count(
        0
    )
    supervisor.get_by_role("button", name="Сравнить версии").click()
    supervisor.get_by_label("Исходная версия").select_option(value=final_id)
    expect(
        supervisor.get_by_role("list", name="Изменения текста по блокам")
        .locator("del")
        .filter(has_text="Исправление")
    ).to_be_visible()

    if args.live_plagiarism:
        user.get_by_label(
            "Версия содержит только демонстрационный текст", exact=False
        ).check()
        with user.expect_response(
            lambda response: (
                response.request.method == "POST"
                and response.url.endswith("/plagiarism-checks")
            )
        ) as response:
            user.get_by_role("button", name="Запустить проверку").click()
        assert response.value.status == 202, response.value.text()
        student_ctx.close()
        student_ctx = browser.new_context()
        user = student_ctx.new_page()
        login(user, args.base, student_email, password)
        user.goto(final_url)
        expect(user.get_by_text("Завершена", exact=True)).to_be_visible(timeout=120_000)
        user.get_by_text("Результаты проверки", exact=True).click()
        expect(user.get_by_text("Оригинальность", exact=True)).to_be_visible()
        expect(user.get_by_role("link", name="Краткий отчёт")).to_be_visible()
        print(
            "Live Antiplagiat worker, saved status and report verified after closing browser context"
        )

    outsider_ctx = browser.new_context()
    outsider = outsider_ctx.new_page()
    login(outsider, args.base, args.outsider, password)
    outsider.goto(final_url)
    expect(outsider.get_by_role("alert")).to_have_text("Запись не найдена.")
    expect(outsider.get_by_text(DEMO_TEXT, exact=False)).to_have_count(0)
    outsider_ctx.close()

    user.goto(work_url)
    expect(user.get_by_text("Подтверждён", exact=True)).to_be_visible()
    user.get_by_role("combobox", name="Статус этапов").select_option("in_review")
    expect(user.get_by_text("Этапов с выбранным статусом пока нет.")).to_be_visible()
    user.get_by_role("combobox", name="Статус этапов").select_option("completed")
    expect(user.get_by_text("Подтверждён", exact=True)).to_be_visible()
    user.set_viewport_size({"width": 390, "height": 844})
    expect(user.get_by_role("heading", name=thesis)).to_be_visible()
    assert user.evaluate("document.documentElement.scrollWidth === innerWidth")
    user.screenshot(path=directory / "student-mobile.png", full_page=True)
    user.get_by_label("Меню профиля").click()
    user.get_by_role("button", name="Выйти").click()
    expect(user.get_by_role("heading", name="Вход в кабинет")).to_be_visible()
    user.goto(work_url)
    expect(user.get_by_role("heading", name="Вход в кабинет")).to_be_visible()
    student_ctx.close()
    supervisor_ctx.close()
    print(
        f"Cabinets, review, document history, progress, isolation and logout verified. Screenshots: {directory}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", default="http://127.0.0.1:5173")
    parser.add_argument("--supervisor", required=True)
    parser.add_argument("--outsider", required=True)
    parser.add_argument("--password-file", required=True, type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--live-plagiarism", action="store_true")
    parser.add_argument("--pdf", action="store_true")
    parser.add_argument("--editor", action="store_true")
    parser.add_argument("--formatting", action="store_true")
    args = parser.parse_args()
    directory = args.output or Path(tempfile.mkdtemp(prefix="norma-cabinets-"))
    directory.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        try:
            accept(browser, args, directory)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
