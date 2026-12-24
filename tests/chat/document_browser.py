"""Start vite on loopback port 5144. Only the Storage and Edge transports are mocks."""

import os, io, zipfile
from playwright.sync_api import sync_playwright

origin = "http://127.0.0.1:5144"
stored = {}


def route(r):
    url = r.request.url
    if not url.startswith(origin + "/"):
        return r.abort()
    path = url[len(origin) :].split("?")[0]
    if path == "/fixture":
        return r.fulfill(
            content_type="text/html", body="<input type=file><a>download</a>"
        )
    if path == "/src/lib/supabase.ts":
        return r.fulfill(
            content_type="text/javascript",
            body="""
          export const supabase={functions:{invoke:async(path,{body})=>{
              if(path!=='chat-attachment-upload?download=1'||body.path!=='test/spark-test.zip')throw Error();
              return {data:await (await fetch('/download',{method:'POST'})).blob()}
          }}}
        """,
        )
    if path == "/chat-attachment-upload":
        assert r.request.headers["content-type"] == "application/zip"
        stored["bytes"] = r.request.post_data_buffer
        return r.fulfill(json={"path": "test/spark-test.zip"})
    if path == "/download":
        return r.fulfill(
            body=stored["bytes"],
            headers={
                "Content-Disposition": "attachment",
                "X-Content-Type-Options": "nosniff",
                "Content-Type": "application/zip",
            },
        )
    return r.continue_()


with sync_playwright() as pw:
    browser = pw.chromium.launch(
        executable_path=os.getenv("CHROME_BIN"), args=["--disable-gpu"]
    )
    page = browser.new_page()
    page.route("**/*", route)
    page.goto(origin + "/fixture")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as archive:
        archive.writestr("note.txt", "hello")
    page.locator("input").set_input_files(
        {
            "name": "test.ZIP",
            "mimeType": "application/octet-stream",
            "buffer": buf.getvalue(),
        }
    )
    page.evaluate(
        """()=>{new MutationObserver(()=>document.querySelector("dialog button")?.click()).observe(document.body,{childList:true})}"""
    )
    assert page.evaluate("""async()=>{
      const {persistAttachment}=await import('/src/lib/chatUpload.ts');
      const {fetchAttachment}=await import('/src/lib/chatAttachments.ts');
      const file=document.querySelector('input').files[0];
      return persistAttachment(async(url,body)=>({data:await (await fetch('/'+url,{method:'POST',body})).json()}),
        file,file.name,null,async path=>{document.querySelector('a').href=URL.createObjectURL(await fetchAttachment(path));document.querySelector('a').download="test.zip";return {error:null}})
    }""") is None
    with page.expect_download(timeout=5000) as item:
        page.locator("a").click()
    assert item.value.path().read_bytes() == buf.getvalue()
    print("Chromium", browser.version, "upload/download OK")
    browser.close()
