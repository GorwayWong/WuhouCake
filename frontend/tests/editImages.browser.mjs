import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createRequire } from 'node:module';
import { calendarDays, createOrderFixture, orderId, workbenchCards } from './orderBrowserFixture.mjs';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.DRAFT_TEST_URL || 'http://127.0.0.1:5197';
let browser;
before(async () => { browser = await chromium.launch({headless:true,channel:'chrome'}); });
after(async () => { await browser?.close(); });
async function until(fn) { for(let i=0;i<200;i++){if(await fn())return;await new Promise(r=>setTimeout(r,25));}throw new Error('timeout'); }
async function fixture() {
 const f=await createOrderFixture(browser,base);
 f.model.permissions.push('ORDER_BUSINESS_DETAILS_READ','ORDER_EDIT'); await f.page.reload();
 await f.complete(); await f.page.getByRole('button',{name:'创建订单',exact:true}).click();
 await f.page.getByRole('link', { name: '新建订单', exact: true }).waitFor();
 await f.page.goto(base+'/#/orders/'+orderId);
 await f.page.getByRole('button',{name:'编辑资料',exact:true}).waitFor();return f;
}
test('选图暂存，取消不上传；资料失败保留，成功后部分图片失败仅重试图片',async()=>{
 const {context,page,model,select,errors}=await fixture();let calls=0,fail=true;
 try {
  await context.route(`**/api/orders/${orderId}/information`,r=>{
   calls++;if(fail)return r.fulfill({status:503,json:{success:false,code:'SERVICE_UNAVAILABLE'}});
   const input=r.request().postDataJSON();model.order.customer.customerName=input.changes.customerName;model.order.version++;
   return r.fulfill({json:{success:true,data:model.order}});
  });
  await page.getByRole('button',{name:'编辑资料',exact:true}).click();await select(['cancel.png']);
  await page.getByText('待保存：保存修改后上传',{exact:true}).waitFor();assert.equal(model.uploads.length,0);
  await page.locator('.information-form').getByRole('button',{name:'取消',exact:true}).click();
  await until(async()=>await page.locator('.information-form').count()===0);assert.equal(model.uploads.length,0);
  await page.getByRole('button',{name:'编辑资料',exact:true}).click();await page.locator('#edit-customerName').fill('更正客户');
  await select(['good.png','retry.png']);await until(async()=>await page.getByText('待保存：保存修改后上传',{exact:true}).count()===2);
  if(process.env.EDIT_SCREENSHOT_DIR){await page.locator('#order-reference-images').scrollIntoViewIfNeeded();await page.screenshot({path:process.env.EDIT_SCREENSHOT_DIR+'/edit-images-staged.png'});}
  await page.locator('.information-form').getByRole('button',{name:'保存修改',exact:true}).click();await until(()=>calls===1);
  assert.equal(model.uploads.length,0);assert.equal(await page.locator('#edit-customerName').inputValue(),'更正客户');
  fail=false;model.failNames.add('retry.png');
  await page.locator('.information-form').getByRole('button',{name:'保存修改',exact:true}).click();
  await page.getByText('资料已保存，仍有图片上传未完成。请点击图片下方的“重试上传”。',{exact:true}).waitFor();assert.equal(model.images.length,1);
  model.failNames.clear();await page.getByRole('button',{name:'重试上传',exact:true}).click();await until(()=>model.images.length===2);
  assert.equal(calls,2);assert.equal(model.uploads.filter(r=>r.name==='good.png').length,1);assert.equal(model.order.customer.customerName,'更正客户');
  assert.deepEqual(errors,[]);
 }finally{await context.close();}
});
test('保存复用校验副本，重试一张后按整单剩余数量反馈', async () => {
 const { context, page, model, select } = await fixture();
 try {
  const names = ['one.png', 'two.png'];
  names.forEach(name => model.failNames.add(name));
  await page.getByRole('button', {name:'编辑资料', exact:true}).click();
  await select(names);
  await page.getByText('待保存：保存修改后上传', {exact:true}).nth(1).waitFor();
  await page.evaluate(() => {
   const read = Blob.prototype.arrayBuffer;
   window.fileReads = 0;
   Blob.prototype.arrayBuffer = function () {
    window.fileReads++;
    return read.call(this);
   };
  });
  await page.locator('.information-form').getByRole('button', {name:'保存修改', exact:true}).click();
  const retry = page.getByRole('button', {name:'重试上传', exact:true});
  await page.locator('.feedback').getByText('资料已保存，部分图片未上传。请在图片区重试。').waitFor();
  assert.equal(model.uploads.length, 2);
  assert.equal(await page.evaluate(() => window.fileReads), 4, '每张只在校验和上传时各读一次');
  model.failNames.clear();
  await retry.first().click();
  await page.getByText('本次已上传 1 张，整单还有 1 张待上传。', {exact:true}).waitFor();
  assert.equal(await page.getByText('图片已上传。', {exact:true}).count(), 0);
  await retry.click();
  await page.getByText('图片已上传。', {exact:true}).waitFor();
  assert.equal(await page.getByText(/部分图片未上传|仍有图片上传未完成|整单还有/).count(), 0);
  assert.deepEqual(model.images.map(image => image.filename).sort(), names);
 } finally { await context.close(); }
});

test('再次编辑只发送新选图片，之前失败的图片仍需明确重试', async () => {
 const {context, page, model, select, queue} = await fixture();
 try {
  const saveImage = async name => {
   await page.getByRole('button', {name:'编辑资料', exact:true}).click();
   await select([name]);
   await page.getByText('待保存：保存修改后上传', {exact:true}).waitFor();
   await page.locator('.information-form').getByRole('button', {name:'保存修改', exact:true}).click();
   await page.getByRole('button', {name:'编辑资料', exact:true}).waitFor();
  };
  model.failNames.add('previous.png');
  await saveImage('previous.png');
  await page.getByRole('button', {name:'重试上传', exact:true}).waitFor();
  model.failNames.clear();
  await saveImage('new.png');
  await page.getByText('本次已上传 1 张，整单还有 1 张待上传。', {exact:true}).waitFor();
  assert.equal(await page.getByText('正在上传图片。', {exact:true}).count(), 0);
  assert.deepEqual(model.uploads.map(row => row.name), ['previous.png', 'new.png']);
  assert.deepEqual((await queue()).map(row => row.name), ['previous.png']);
  await page.getByRole('button', {name:'重试上传', exact:true}).click();
  await page.getByText('图片已上传。', {exact:true}).waitFor();
  assert.equal(model.uploads.at(-1).key, model.uploads[0].key);
  assert.deepEqual(await queue(), []);
 } finally { await context.close(); }
});
test('连续拒绝上传后仍可读回两份原图，重复的失败状态不重写文件', async () => {
 const {context, page, model, select, queue, png} = await fixture();
 try {
  let attempts = 0;
  await context.route(`**/api/orders/${orderId}/images`, route => {
   if (route.request().method() !== 'POST' || ++attempts > 2) return route.fallback();
   return route.fulfill({status:403, json:{success:false, code:'FORBIDDEN'}});
  });
  await page.evaluate(() => {
   const put = IDBObjectStore.prototype.put;
   window.fileRewrites = 0;
   IDBObjectStore.prototype.put = function (...args) {
    if (this.name === 'files') window.fileRewrites++;
    return put.apply(this, args);
   };
  });
  await select(['first.png', 'second.png']);
  const retry = page.getByRole('button', {name:'重试上传', exact:true});
  await page.getByText('上传权限已变更，请恢复权限后重试。').waitFor();
  const writes = await page.evaluate(() => window.fileRewrites);
  assert.equal(writes, 2, '两条文件记录都要保存失败标记，旧标签页才能识别并暂停自动上传');
  await retry.first().click();
  await until(async () => attempts === 2 && await retry.first().isEnabled());
  assert.equal(await page.evaluate(() => window.fileRewrites), writes);
  await page.reload();
  await retry.nth(1).waitFor();
  assert.equal(attempts, 2);
  const bytes = await page.evaluate(async id => {
   const { imageQueue } = await import('/src/draftImages.ts');
   const rows = await imageQueue('alice', id);
   return Promise.all(rows.map(async row => Array.from(new Uint8Array(await row.file.arrayBuffer()))));
  }, orderId);
  assert.deepEqual(bytes, [[...png], [...png]]);
  await retry.first().click();
  await page.getByText('本次已上传 1 张，整单还有 1 张待上传。').waitFor();
  await page.getByRole('button', {name:'移除待上传图片'}).click();
  await until(async () => (await queue()).length === 0);
  assert.equal(model.uploads.length, 1);
 } finally { await context.close(); }
});
test('仅加图可以保存，重载暂存不自动上传且可取消恢复',async()=>{
 const {context,page,model,select,errors}=await fixture();
 try{
  await page.getByRole('button',{name:'编辑资料',exact:true}).click();await select(['recover.png']);
  await page.getByText('待保存：保存修改后上传',{exact:true}).waitFor();await page.reload();
  await page.getByRole('button',{name:'继续编辑并恢复图片',exact:true}).click();assert.equal(model.uploads.length,0);
  await page.locator('.information-form').getByRole('button',{name:'保存修改',exact:true}).click();await until(()=>model.images.length===1);
  assert.equal(model.order.version,0);assert.deepEqual(errors,[]);
 }finally{await context.close();}
});
test('未知状态仍显示两张订单卡片，详情只读',async()=>{
 const {context,page,model}=await fixture();
 try{
  model.order.status='FUTURE_STAGE';const date=model.order.fulfillment.requestedReceiveDate;
  const rows=[{...model.order,calendarDate:date,plannedHandoffAt:null,plannedFinishAt:null,fulfillmentType:'PICKUP'}, {...model.order,orderId:'30000000-0000-4000-8000-000000000003',calendarDate:date,plannedHandoffAt:null,plannedFinishAt:null,fulfillmentType:'PICKUP'}];
  await context.route('**/api/orders/workbench/cards?**',r=>r.fulfill({json:{success:true,data:workbenchCards(r.request(), rows)}}));
  await context.route('**/api/orders/calendar/days?**',r=>r.fulfill({json:{success:true,data:calendarDays(rows)}}));
  await page.goto(base+'/#/?date='+date);await page.reload();
  await page.locator('.order-summary-card').first().waitFor();assert.equal(await page.locator('.order-summary-card').count(),2);
  await page.locator(`.order-summary-card[data-order-id="${orderId}"]`).click();
  await page.getByText('页面暂不识别此订单状态',{exact:false}).waitFor();
  assert.equal(await page.getByRole('button',{name:'编辑资料',exact:true}).isDisabled(),true);
 }finally{await context.close();}
});

test('取消清理失败保留暂存与编辑，重试取消才清理完成',async()=>{
 const {context,page,model,select}=await fixture();
 try{
  await page.getByRole('button',{name:'编辑资料',exact:true}).click();await select(['cancel-failure.png']);
  await page.getByText('待保存：保存修改后上传',{exact:true}).waitFor();
  await page.evaluate(()=>{window.originalImageTransaction=IDBDatabase.prototype.transaction;IDBDatabase.prototype.transaction=function(stores,mode,...rest){if(mode==='readwrite')throw new DOMException('denied','SecurityError');return window.originalImageTransaction.call(this,stores,mode,...rest);};});
  await page.locator('.information-form').getByRole('button',{name:'取消',exact:true}).click();
  await page.locator('#order-reference-images').getByText('暂存图片未能清理，编辑内容已保留，请重试取消。',{exact:true}).waitFor();
  assert.equal(await page.locator('.information-form').count(),1);assert.equal(model.uploads.length,0);
  await page.evaluate(()=>{IDBDatabase.prototype.transaction=window.originalImageTransaction;});
  await page.locator('.information-form').getByRole('button',{name:'取消',exact:true}).click();await until(async()=>await page.locator('.information-form').count()===0);
  assert.equal(await page.getByText('待保存：保存修改后上传',{exact:true}).count(),0);
 }finally{await context.close();}
});

test('普通编辑取消不依赖图片存储', async () => {
 const {context,page}=await fixture();
 try {
  await page.getByRole('button',{name:'编辑资料',exact:true}).click();
  await page.locator('#edit-customerName').fill('普通编辑');
  await page.evaluate(()=>{ IDBDatabase.prototype.transaction=function(){throw new DOMException('denied','SecurityError');}; });
  await page.locator('.information-form').getByRole('button',{name:'取消',exact:true}).click();
  await until(async()=>await page.locator('.information-form').count()===0);
 } finally {await context.close();}
});
test('双标签页及复制标签页不能访问原会话图片，刷新保留清单并发现缺文件', async () => {
 const {context,page,select,model}=await fixture();
 try {
  await page.getByRole('button',{name:'编辑资料',exact:true}).click(); await select(['private.png']);
  await page.getByText('待保存：保存修改后上传',{exact:true}).waitFor();
  const copy = await page.evaluate(()=>Object.fromEntries(Object.entries(sessionStorage)));
  const other=await context.newPage();
  await other.goto(base+'/#/orders/'+orderId);
  await other.evaluate(copy=>{for(const [k,v] of Object.entries(copy))sessionStorage.setItem(k,v);},copy);
  await other.reload();await other.getByRole('button',{name:'编辑资料',exact:true}).click();
  assert.equal(await other.getByText('private.png',{exact:true}).count(),0);
  await other.locator('.information-form').getByRole('button',{name:'取消',exact:true}).click();
  const rows=await page.evaluate(async()=>{
   const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('wuhou-order-images',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
   return new Promise(resolve=>{const tx=db.transaction('files','readwrite'); const req=tx.objectStore('files').getAll();req.onsuccess=()=>{for(const row of req.result)tx.objectStore('files').delete(row.key);};tx.oncomplete=()=>resolve(req.result.map(r=>({size:r.file.size,name:r.name})));});
  });
  assert.equal(rows[0].size>0,true);
  await page.reload();await page.getByRole('button',{name:'继续编辑并恢复图片',exact:true}).click();
  await page.locator('.information-form').getByRole('button',{name:'保存修改',exact:true}).click();
  await page.getByText('暂存图片缺失，请重新选择或移除缺失图片后保存。',{exact:false}).waitFor();
  assert.equal(model.uploads.length,0);
  await page.getByRole('button',{name:'移除暂存图片',exact:true}).click();
  await page.locator('.information-form').getByRole('button',{name:'取消',exact:true}).click();
  await until(async()=>await page.locator('.information-form').count()===0);
 } finally {await context.close();}
});

for (const failure of ['503', 'network']) test(`退出${failure}保留草稿图片及真实文件`, async () => {
 const {context, page, select} = await createOrderFixture(browser, base);
 try {
  await select(['logout.png']);
  await context.route('**/api/auth/logout', route => failure === 'network' ? route.abort('failed')
    : route.fulfill({status: 503, json: {success: false, code: 'SERVICE_UNAVAILABLE'}}));
  await page.getByRole('button', {name: '退出登录', exact: true}).click();
  await page.getByRole('button', {name: '保存草稿并退出', exact: true}).click();
  await page.getByRole('button', {name: '退出登录', exact: true}).waitFor();
  await page.getByText('logout.png', {exact: true}).waitFor();
  const images = await page.evaluate(async () => {
   const { readCreationDraft } = await import('/src/creationDraftStorage.ts');
   const { images } = (await readCreationDraft('order:alice')).value;
   return images.map(({name, file}) => ({name, size: file.size}));
  });
  assert.equal(images.length, 1);
  assert.equal(images[0].name, 'logout.png');
  assert.ok(images[0].size > 0);
 } finally { await context.close(); }
});

async function saveWithStagedImages({context, page, model, select}, names) {
 await context.route(`**/api/orders/${orderId}/information`, async route => {
  model.order.customer.customerName = route.request().postDataJSON().changes.customerName;
  model.order.version++;
  await page.evaluate(() => {
   window.originalImageTransaction = IDBDatabase.prototype.transaction;
   IDBDatabase.prototype.transaction = function(stores, mode, ...rest) {
    if (this.name === 'wuhou-order-images' && mode === 'readwrite') throw new DOMException('denied', 'SecurityError');
    return window.originalImageTransaction.call(this, stores, mode, ...rest);
   };
  });
  return route.fulfill({json:{success:true,data:model.order}});
 });
 await page.getByRole('button', {name:'编辑资料', exact:true}).click();
 await page.locator('#edit-customerName').fill('已保存资料');
 await select(names);
 await until(async () => await page.getByText('待保存：保存修改后上传', {exact:true}).count() === names.length);
 await page.locator('.information-form').getByRole('button', {name:'保存修改', exact:true}).click();
 await page.locator('.feedback').getByText('资料已保存，部分图片未上传。请在图片区重试。').waitFor();
 assert.equal(model.uploads.length, 0);
 await page.evaluate(() => { IDBDatabase.prototype.transaction = window.originalImageTransaction; });
}

test('转队列时第二张文件不可读，整批保留并可重新上传', async () => {
 const f = await fixture(), {context, page, model, queue} = f;
 try {
  await saveWithStagedImages(f, ['first.png', 'second.png']);
  await page.evaluate(() => {
   const read = Blob.prototype.arrayBuffer;
   let count = 0;
   Blob.prototype.arrayBuffer = function () {
    if (++count !== 2) return read.call(this);
    Blob.prototype.arrayBuffer = read;
    return Promise.reject(new DOMException('missing', 'NotFoundError'));
   };
  });
  const resume = page.getByRole('button', {name:'继续上传图片', exact:true});
  await resume.first().click();
  await page.getByText(/second.png：暂存图片无法读取/).waitFor();
  assert.deepEqual(await queue(), []);
  assert.equal(await resume.count(), 2);
  assert.equal(model.uploads.length, 0);
  await resume.first().click();
  await until(() => model.uploads.length === 2);
  assert.deepEqual(model.uploads.map(row => row.name).sort(), ['first.png', 'second.png']);
 } finally { await context.close(); }
});

test('继续上传的详情读取超时后保留原暂存，仅重试原图片', async () => {
 const f = await fixture(), {context, page, model} = f;
 let detailReads = 0;
 try {
  await saveWithStagedImages(f, ['partial.png']);
  const upload = page.getByRole('button', {name:'继续上传图片', exact:true});
  const stagedImage = () => page.evaluate(async () => {
   const { editImageQueue, readDraftImage } = await import('/src/draftImages.ts');
   const [row] = await editImageQueue('alice', location.hash.split('/').at(-1));
   const image = await readDraftImage(row, row.itemId, row.id);
   return { id: image.id, size: image.file.size };
  });
  const staged = await stagedImage();
  await page.clock.install();
  const detailPath = `**/api/orders/${orderId}`;
  const holdDetail = async () => { detailReads++; }; // Keep the request open until the page cancels it.
  await context.route(detailPath, holdDetail);
  await upload.click();
  await until(() => detailReads === 1);
  await page.getByText('正在保存图片，请稍候…', {exact:true}).waitFor();
  await page.clock.fastForward(30_000);
  await page.getByText('读取超时，当前资料可能不是最新的，请重试', {exact:true}).waitFor();
  await until(() => upload.isEnabled());
  await until(() => page.getByRole('button', {name:'退出登录', exact:true}).isEnabled());
  assert.deepEqual(await stagedImage(), staged);
  assert.equal(model.uploads.length, 0);
  assert.equal(detailReads, 1);
  await context.unroute(detailPath, holdDetail);
  await upload.click();
  await until(() => model.images.length === 1);
  assert.equal(model.order.version, 1);
  assert.deepEqual(model.uploads.map(({key}) => key), [staged.id]);
 } finally {await context.close();}
});

test('继续上传后的列表补读离线暂停，已传图片可见且失败文件只在手动重试时提交', async () => {
 const f = await fixture(), {context, page, model, png, queue} = f;
 try {
  const history = { imageId:'40000000-0000-4000-8000-000000000004', orderId,
   filename:'history.png', contentType:'image/png', size:png.length, width:10, height:10,
   uploadedBy:'alice', uploaderNameSnapshot:'alice', uploadedAt:'2026-11-04T07:59:00Z' };
  model.images.push(history);
  await page.reload();
  const images = page.locator('#order-reference-images');
  await images.getByText('history.png', {exact:true}).waitFor();
  await saveWithStagedImages(f, ['accepted.png', 'retry-after-offline.png']);
  const retainedFile = () => page.evaluate(async id => {
   const { editImageQueue, imageQueue, readDraftImage } = await import('/src/draftImages.ts');
   const staged = (await editImageQueue('alice', id)).find(row => row.name === 'retry-after-offline.png');
   const row = staged ? await readDraftImage(staged, staged.itemId, staged.id)
     : (await imageQueue('alice', id)).find(row => row.name === 'retry-after-offline.png');
   const bytes = Array.from(new Uint8Array(await row.file.arrayBuffer()));
   return { id:row.id, bytes };
  }, orderId);
  const original = await retainedFile();
  model.failNames.add('retry-after-offline.png');
  await page.clock.install();
  let dropped = false, readsAfterDrop = 0;
  const imagesPath = `/api/orders/${orderId}/images`;
  await context.route(`**${imagesPath}`, async route => {
   if (route.request().method() !== 'GET' || model.uploads.length < 2) return route.fallback();
   if (dropped) { readsAfterDrop++; return route.fallback(); }
   dropped = true;
   await context.setOffline(true);
   await route.abort('internetdisconnected');
  });
  await images.getByRole('button', {name:'继续上传图片', exact:true}).first().click();
  await until(() => dropped);
  await page.clock.runFor(2_000);
  assert.equal(await page.evaluate(() => navigator.onLine), false);
  assert.equal(readsAfterDrop, 0);
  const edit = page.getByRole('button', {name:'编辑资料', exact:true});
  await until(() => edit.isEnabled());
  await until(() => page.getByRole('button', {name:'退出登录', exact:true}).isEnabled());
  await images.getByText('1 / 5 张 · 1 张待上传', {exact:true}).waitFor();
  await images.getByRole('button', {name:'移除图片：accepted.png', exact:true}).waitFor();
  assert.equal(await images.getByText('history.png', {exact:true}).count(), 1);
  const pending = await queue();
  assert.deepEqual(pending.map(row => row.name), ['retry-after-offline.png']);
  assert.ok(pending[0].error);
  assert.deepEqual(await retainedFile(), original);
  await edit.click();
  await page.locator('#edit-customerName').waitFor();
  await page.locator('.information-form').getByRole('button', {name:'取消', exact:true}).click();
  await edit.waitFor();
  const detailUrl = page.url();
  await page.getByRole('link', {name:'日历工作台', exact:true}).click();
  await edit.waitFor({state:'detached'});
  await page.goto(detailUrl);
  await edit.waitFor();
  const freshList = page.waitForResponse(response => response.ok() && new URL(response.url()).pathname === imagesPath && response.request().method() === 'GET');
  await context.setOffline(false);
  assert.deepEqual((await (await freshList).json()).data.map(row => row.filename), ['history.png', 'accepted.png']);
  await page.clock.runFor(2_000);
  assert.equal(model.uploads.length, 2);
  assert.equal(model.uploads.find(row => row.name === 'retry-after-offline.png').key, original.id);
  await images.getByText('1 / 5 张 · 1 张待上传', {exact:true}).waitFor();
  model.failNames.clear();
  await images.getByRole('button', {name:'重试上传', exact:true}).click();
  await images.getByText('2 / 5 张', {exact:true}).waitFor();
  assert.deepEqual(await queue(), []);
  assert.equal(model.uploads.filter(row => row.name === 'accepted.png').length, 1);
  assert.deepEqual(model.uploads.filter(row => row.name === 'retry-after-offline.png').map(row => row.key), [original.id, original.id]);
  assert.equal(model.order.version, 1);
 } finally {await context.close();}
});

test('移除图片请求无响应时释放写入状态，每次确认只提交一次', async () => {
 const {context,page,model,select}=await fixture();
 try {
  await select(['delete-timeout.png']);
  const remove = page.getByRole('button', {name:'移除图片：delete-timeout.png', exact:true});
  const edit = page.getByRole('button', {name:'编辑资料', exact:true});
  const logout = page.getByRole('button', {name:'退出登录', exact:true});
  await until(() => model.images.length === 1);
  await remove.waitFor();
  await until(() => remove.isEnabled());
  let deletes = 0;
  const imagePath = `**/api/orders/${orderId}/images/${model.images[0].imageId}`;
  await context.route(imagePath, async route => {
   if (route.request().method() !== 'DELETE') return route.fallback();
   deletes++; // Keep the request open until the page cancels it.
  });
  await page.clock.install();
  page.once('dialog', dialog => dialog.accept());
  await remove.click();
  await until(() => deletes === 1);
  assert.equal(await edit.isDisabled(), true);
  assert.equal(await logout.isDisabled(), true);
  await page.clock.fastForward(60_000);
  await page.getByText('保存结果尚未确认，当前输入已保留，请核对结果后重试。', {exact:true}).waitFor();
  await until(() => edit.isEnabled());
  await until(() => logout.isEnabled());
  await page.clock.fastForward(60_000);
  assert.equal(deletes, 1);
  assert.equal(model.images.length, 1);
 } finally {await context.close();}
});

test('移除成功后补读离线暂停，图片即时退出列表且重连后刷新', async () => {
 const {context,page,model,select}=await fixture();
 try {
  await select(['delete-offline.png']);
  const remove = page.getByRole('button', {name:'移除图片：delete-offline.png', exact:true});
  const edit = page.getByRole('button', {name:'编辑资料', exact:true});
  await until(() => model.images.length === 1);
  await remove.waitFor();
  await until(() => remove.isEnabled());
  const imagePath = `**/api/orders/${orderId}/images`;
  let offlineRead = false, reconnected = false;
  const holdRefetch = async route => {
   if (route.request().method() !== 'GET' || model.images.length) return route.fallback();
   if (offlineRead) { reconnected = true; return route.fallback(); }
   offlineRead = true;
   await context.setOffline(true);
   await route.abort('internetdisconnected');
  };
  await page.clock.install();
  await context.route(imagePath, holdRefetch);
  page.once('dialog', dialog => dialog.accept());
  await remove.click();
  await page.getByText('参考图片已移除。', {exact:true}).waitFor();
  await until(() => offlineRead);
  await page.clock.runFor(2_000);
  assert.equal(await page.evaluate(() => navigator.onLine), false);
  assert.equal(reconnected, false);
  assert.equal(await remove.count(), 0);
  await until(() => edit.isEnabled());
  await until(() => page.getByRole('button', {name:'退出登录', exact:true}).isEnabled());
  await context.setOffline(false);
  await until(() => reconnected);
  assert.equal(await remove.count(), 0);
 } finally {await context.close();}
});
test('退出成功但图片清理失败，登录页提示且文件仍保留', async () => {
 const {context, page, select, complete, saved} = await createOrderFixture(browser, base);
 try {
  await select(['cleanup.png']);
  await complete();
  await context.route('**/api/orders', route => route.fulfill({status: 400, json: {success: false, code: 'VALIDATION_FAILED'}}));
  await page.getByRole('button', {name: '创建订单', exact: true}).click();
  await page.getByText(/填写内容不符合要求/).waitFor();
  await until(async () => (await saved()) === null);
  await context.route('**/api/auth/logout', route => route.fulfill({json: {success: true, data: null}}));
  await page.evaluate(() => {
   const transaction = IDBDatabase.prototype.transaction;
   IDBDatabase.prototype.transaction = function(stores, mode, ...rest) {
    if (this.name === 'wuhou-order-images' && mode === 'readwrite') throw new DOMException('denied', 'SecurityError');
    return transaction.call(this, stores, mode, ...rest);
   };
  });
  await page.getByRole('button', {name: '退出登录', exact: true}).click();
  await page.getByRole('button', {name: '不保存并退出', exact: true}).click();
  await page.getByText(/本机临时图片未能清理/).waitFor();
  assert.equal(await saved(), null);
  const sizes = await page.evaluate(async () => {
   const db = await new Promise(resolve => { const request = indexedDB.open('wuhou-order-images', 1); request.onsuccess = () => resolve(request.result); });
   return new Promise(resolve => {
    const request = db.transaction('files').objectStore('files').getAll();
    request.onsuccess = () => resolve(request.result.map(row => row.file.size));
   });
  });
  assert.ok(sizes.some(size => size > 0));
 } finally { await context.close(); }
});

test('重试立即反馈，暂存文件短读时保留失败项，重新选择后上传', async () => {
  const { context, page, model, select, queue, png } = await fixture();
  const images = page.locator('#order-reference-images');
  try {
    model.failNames.add('saved.png');
    await select(['saved.png']);
    await until(async () => (await queue()).some(row => row.error));
    const original = (await queue())[0];
    await page.evaluate(() => {
      const read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function () {
        Blob.prototype.arrayBuffer = read;
        return new Promise(resolve => { window.finishShortRead = () => resolve(new ArrayBuffer(0)); });
      };
    });
    await images.getByRole('button', { name: '重试上传', exact: true }).click();
    await images.getByRole('status').filter({ hasText: '正在重试' }).waitFor();
    await page.waitForFunction(() => typeof window.finishShortRead === 'function');
    await page.evaluate(() => window.finishShortRead());
    await images.getByText('本机暂存图片无法读取，请重新选择。', { exact: true }).waitFor();
    assert.equal(model.uploads.length, 1);
    assert.equal(await images.getByRole('button', { name: '重试上传' }).count(), 0);
    await page.reload();
    const replace = images.getByRole('button', { name: '重新选择图片' });
    const choose = async (name, buffer) => {
      const chooser = page.waitForEvent('filechooser');
      await replace.click();
      await (await chooser).setFiles({ name, mimeType: 'image/png', buffer });
    };
    await choose('empty.png', Buffer.alloc(0));
    await images.getByText(/empty.png：图片为空/).waitFor();
    assert.equal((await queue())[0].id, original.id);
    await choose('replacement.png', png);
    await images.getByText('1 / 5 张', { exact: true }).waitFor();
    assert.deepEqual(model.uploads.map(row => row.name), ['saved.png', 'replacement.png']);
    assert.equal(model.uploads[1].itemId, original.itemId);
    assert.deepEqual(await queue(), []);
  } finally { await context.close(); }
});
