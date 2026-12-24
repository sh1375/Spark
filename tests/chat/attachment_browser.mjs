// Test the real React composers with an in-memory Supabase transport.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const app = await build({
  bundle: true,
  write: false,
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
    import {createRoot} from 'react-dom/client';
    import {ChatInputBar} from './src/components/Chat/ChatInputBar';
    import {ChannelInputBar} from './src/components/Channels/ChannelInputBar';
    window.uploads=[]; window.texts=[]; window.state='DISABLED';
    const props={currentUserId:'user',canPost:true,allUsers:[],allProfiles:[],members:[],
      onSent(){},onCancelReply(){},onCancelEdit(){}};
    createRoot(document.body).render(<>
      <ChatInputBar {...props} conversationId="chat"/>
      <ChannelInputBar {...props} channelType="group" channelId="group"/>
      <ChannelInputBar {...props} channelType="channel" channelId="channel"/>
    </>);`,
  },
  plugins: [
    {
      name: 'fixture',
      setup(b) {
        b.onResolve({ filter: /\/(supabase|PermissionsContext|notifications)$/ }, (args) => ({
          path: args.path,
          namespace: 'mock',
        }));
        b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
          contents: `
      export const usePermissions=()=>({hasPermission:()=>true});
      export const insertNotification=()=>{};
      export const supabase={functions:{invoke:async(path)=>{
        if (!path.includes('effective=1')){window.uploads.push(path);return {error:{status:403}};}
        if(window.state==='NETWORK')throw TypeError();
        if(window.state==='allow')return {data:{extensions:['csv'],maxBytes:1048576,encrypted:false}};
        return {error:{context:Response.json({code:window.state},{status:window.state==='SCANNER'?503:403})}};
      }}, from:()=>({insert(row){window.texts.push(row.body);return {select:()=>({single:()=>({})})}}})};`,
        }));
      },
    },
  ],
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium' });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  page.on('pageerror', (e) => console.error(e.message));
  let dialogs = 0;
  page.on('filechooser', () => dialogs++);
  await page.setContent('<body></body>');
  await page.addScriptTag({ content: app.outputFiles[0].text });
  const inputs = page.locator('input[type=file]');
  await inputs.first().waitFor({ state: 'attached' });
  assert.equal(await inputs.count(), 3);
  for (const [state, phrase] of [
    ['DISABLED', 'طبق سیاست امنیتی'],
    ['STOPPED', 'توقف اضطراری'],
    ['SCANNER', 'سرویس بررسی امنیت فایل'],
    ['NETWORK', 'ارتباط قطع'],
    ['DESTINATION', 'این گفتگو'],
  ]) {
    await page.evaluate((value) => {
      window.state = value;
      dispatchEvent(new Event('spark-attachment-policy'));
    }, state);
    await page.waitForFunction(
      (text) =>
        [...document.querySelectorAll('[role=status]')].filter((el) => el.textContent.includes(text))
          .length === 3,
      phrase,
    );
    assert.ok(await inputs.evaluateAll((nodes) => nodes.every((el) => el.disabled)));
    assert.equal(await page.locator('button:disabled svg.lucide-paperclip').count(), 3);
    await page.evaluate(() => {
      document.querySelectorAll('svg.lucide-paperclip').forEach((el) => el.closest('button').click());
      for (const el of document.querySelectorAll('textarea')) {
        const data = new DataTransfer();
        data.items.add(new File(['x,1'], 'x.csv', { type: 'text/csv' }));
        el.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        );
        el.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
      }
    });
  }
  for (const field of await page.locator('textarea').all()) {
    await field.fill('متن آزمایشی');
    await page.locator('button:enabled:has(svg.lucide-send)').first().click();
  }
  await page.waitForFunction(() => window.texts.length === 3);
  assert.equal(dialogs, 0);
  assert.deepEqual(await page.evaluate(() => window.uploads), []);
  await page.evaluate(() => {
    window.state = 'allow';
    dispatchEvent(new Event('focus'));
  });
  await page.waitForFunction(() =>
    [...document.querySelectorAll('input[type=file]')].every((i) => !i.disabled && i.accept === '.csv'),
  );
  const csv = { name: 'test.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b\n1,2\n') };
  await page.evaluate(() => {
    window.state = 'STOPPED';
  });
  await inputs.first().setInputFiles(csv);
  await page.waitForFunction(() => document.querySelector('input[type=file]').disabled);
  assert.deepEqual(await page.evaluate(() => window.uploads), []);
  await page.evaluate(() => {
    window.state = 'allow';
    dispatchEvent(new Event('focus'));
  });
  await page.waitForFunction(() => !document.querySelector('input[type=file]').disabled);
  await inputs.first().setInputFiles(csv);
  await page.waitForFunction(() => window.uploads.length === 1);
  page.on('dialog', (dialog) => dialog.accept());
  await page.evaluate(() => {
    const fields = document.querySelectorAll('textarea');
    const data = new DataTransfer();
    data.items.add(new File(['n,v\n1,-1\n'], 'allowed.csv', {type:'text/csv'}));
    fields[1].dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
    fields[2].dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));
  });
  await page.waitForFunction(() => window.uploads.length === 3);
  console.log('PASS Chromium: direct/group/channel, denial, paste/drop, text, policy refresh and upload');
} finally {
  await browser.close();
}
