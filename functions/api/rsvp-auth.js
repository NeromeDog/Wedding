
const encoder = new TextEncoder();
const COOKIE_NAME = "wedding_rsvp_session";
const SESSION_LENGTH = 86400;

async function sign(value, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC", key, encoder.encode(value)
  );

  return Array.from(new Uint8Array(signature))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

function equal(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) {
    difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return difference === 0;
}

function reply(data, status = 200, headers = {}) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      ...headers
    }
  });
}

export async function session(request,env) {
 if(!env.RSVP_SESSION_SECRET||!env.DB)return null;
 const token=(request.headers.get('Cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(COOKIE_NAME+'='))?.slice(COOKIE_NAME.length+1)||'';
 const [id,expiry,sig]=token.split('.');
 if(!/^\d+$/.test(id)||!/^\d+$/.test(expiry)||Number(expiry)<=Date.now()||!sig)return null;
 const row=await env.DB.prepare('SELECT * FROM invitations WHERE invitation_id=?').bind(Number(id)).first();
 if(!row||!equal(sig,await sign(`invite:${id}:${expiry}:${row.invitation_code}`,env.RSVP_SESSION_SECRET)))return null;
 return row;
}
export async function isAuthenticated(request,env){return !!await session(request,env);}
export async function onRequestGet({request,env}){
 const i=await session(request,env);if(!i)return reply({authenticated:false});
 const contact=await env.DB.prepare('SELECT email,phone,song_requests FROM rsvps WHERE rsvp_id=?').bind(i.rsvp_id).first();
 const {results:guests}=await env.DB.prepare('SELECT g.guest_id,g.full_name,g.attendance,m.starter_id,m.main_id,m.dessert_id,m.dietary_requirements,m.wine_preference FROM guests g LEFT JOIN meal_choices m ON m.guest_id=g.guest_id WHERE g.rsvp_id=? ORDER BY g.is_lead_guest DESC,g.guest_id').bind(i.rsvp_id).all();
 return reply({authenticated:true,contact,guests,received:!!i.response_received_at});
}
export async function onRequestPost({request,env}){
 if(!env.DB||!env.RSVP_SESSION_SECRET)return reply({success:false,message:'Access unavailable.'},503);
 if(request.headers.get('Origin')!==new URL(request.url).origin)return reply({success:false},403);
 let body;try{body=await request.json()}catch{return reply({success:false},400)}
 if(body?.action==='logout')return reply({success:true},200,{'Set-Cookie':`${COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict`});
 const now=Date.now(), ip=request.headers.get('CF-Connecting-IP');if(!ip)return reply({success:false,message:'Access unavailable.'},503);
 const key=await sign('rate:'+ip,env.RSVP_SESSION_SECRET);
 const row=await env.DB.prepare(`INSERT INTO rsvp_login_attempts(client_key,attempts,window_started_at) VALUES (?,1,?) ON CONFLICT(client_key) DO UPDATE SET attempts=CASE WHEN window_started_at<=? THEN 1 ELSE attempts+1 END,window_started_at=CASE WHEN window_started_at<=? THEN excluded.window_started_at ELSE window_started_at END RETURNING attempts`).bind(key,now,now-900000,now-900000).first();
 if(row.attempts>5)return reply({success:false,message:'Too many attempts. Please try again in 15 minutes.'},429);
 const code=typeof body?.password==='string'?body.password.trim().toUpperCase():'';
 const i=/^[A-HJ-NP-Z2-9]{6}$/.test(code)?await env.DB.prepare('SELECT * FROM invitations WHERE invitation_code=?').bind(code).first():null;
 if(!i)return reply({success:false,message:"Nero and Rome say that's not quite right!"},401);
 await env.DB.prepare('DELETE FROM rsvp_login_attempts WHERE client_key=?').bind(key).run();
 const expiry=String(now+SESSION_LENGTH*1000),id=i.invitation_id,sig=await sign(`invite:${id}:${expiry}:${i.invitation_code}`,env.RSVP_SESSION_SECRET);
 return reply({success:true},200,{'Set-Cookie':`${COOKIE_NAME}=${id}.${expiry}.${sig}; Max-Age=${SESSION_LENGTH}; Path=/; HttpOnly; Secure; SameSite=Strict`});
}
