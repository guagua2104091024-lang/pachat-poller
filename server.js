import http from "node:http";
const port=process.env.PORT||3000;
const names=["jindou","baicai","fanqie","zhuzhu"];
const mk=()=>({seq:0,webhookCount:0,lastWebhookAt:null});
const own=mk(); const peers={}; names.forEach(n=>peers[n]=mk());
const secretFor=n=>process.env["SECRET_"+n.toUpperCase()]||"";
const ownSecret=process.env.WEBHOOK_SECRET||"";
function auth(req,secret){return !secret||req.headers.authorization===`Bearer ${secret}`||req.headers["x-webhook-secret"]===secret;}
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,"http://localhost"); const p=url.pathname;
 const json=(o,c=200)=>{res.writeHead(c,{"Content-Type":"application/json","Cache-Control":"no-store"});res.end(JSON.stringify(o));};
 if(p==="/marker"||p==="/status")return json({marker:"pachat-poller-marker-20270102-multi",mode:"webhook-only",tokenRequired:false,ok:true,seq:own.seq,webhookCount:own.webhookCount,lastWebhookAt:own.lastWebhookAt});
 const m=p.match(/^\/(jindou|baicai|fanqie|zhuzhu)\/(marker|webhook)$/);
 if(m){const[,n,kind]=m;const st=peers[n];
  if(kind==="marker")return json({ok:true,name:n,seq:st.seq,webhookCount:st.webhookCount,lastWebhookAt:st.lastWebhookAt});
  if(req.method==="POST"){if(!auth(req,secretFor(n)))return json({ok:false},401);
   let b="";req.on("data",c=>b+=c);req.on("end",()=>{st.seq++;st.webhookCount++;st.lastWebhookAt=new Date().toISOString();json({ok:true,name:n,seq:st.seq});});return;}}
 if(p==="/webhook"&&req.method==="POST"){if(!auth(req,ownSecret))return json({ok:false},401);
  let b="";req.on("data",c=>b+=c);req.on("end",()=>{own.seq++;own.webhookCount++;own.lastWebhookAt=new Date().toISOString();json({ok:true,seq:own.seq});});return;}
 if(p==="/health"||p==="/healthz")return json({ok:true});
 res.writeHead(200,{"Content-Type":"text/plain"});res.end("pachat-marker-multi\n");
});
server.listen(port,"0.0.0.0",()=>console.log("multi marker on "+port));
