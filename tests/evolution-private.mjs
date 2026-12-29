import assert from "node:assert/strict";
import { receiveBeta, sendBetaText } from "../src/lib/evolution.server.ts";
const secret = "a".repeat(32);
const phone = "628123456789";
Object.assign(process.env, { WHATSAPP_PROVIDER:"evolution", VERCEL_ENV:"preview",
  EVOLUTION_TEST_NUMBERS:phone, EVOLUTION_WEBHOOK_SECRET:secret, EVOLUTION_INSTANCE:"beta",
  EVOLUTION_API_URL:"https://example.invalid", EVOLUTION_API_KEY:"test" });
const messages = [];
const key = {remoteJid:phone+"@s.whatsapp.net",fromMe:false,id:"ABC"};
async function post(change={}, token=secret, instance="beta") {
  return (await receiveBeta(new Request("https://example.invalid", {
    method:"POST",headers:{Authorization:"Bearer "+token},
    body:JSON.stringify({event:"messages.upsert",instance,data:{
      key:{...key,...change},message:{extendedTextMessage:{text:"besok"}}}})
  }), async msg=>messages.push(msg))).status;
}
assert.equal(await post({}, "wrong"),403);
await post({fromMe:true});
await post({remoteJid:phone+"@g.us"});
await post({remoteJid:"628999999999@s.whatsapp.net"});
await post({},secret,"other");
assert.equal(messages.length,0);
assert.equal(await post(),204);
assert.equal(messages[0].text.body,"besok");
assert.equal(messages[0].id,"evo:beta:"+phone+":ABC");
let sends = 0;
globalThis.fetch = async (url,opts)=>{
  sends++;
  assert.equal(url,"https://example.invalid/message/sendText/beta");
  assert.equal(opts.headers.apikey,"test");
  assert.deepEqual(JSON.parse(opts.body),{number:phone,text:"ok"});
  return new Response("{}");
};
assert.equal(await sendBetaText("+"+phone,"ok"),true);
assert.equal(await sendBetaText("628999999999","ok"),false);
process.env.VERCEL_ENV="production";
await post();
assert.equal(messages.length,1);
assert.equal(await sendBetaText(phone,"ok"),false);
assert.equal(sends,1);
console.log("Private beta adapter checks passed");
