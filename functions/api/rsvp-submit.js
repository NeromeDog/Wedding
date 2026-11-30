import { session } from './rsvp-auth.js';
const reply = (data,status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
export async function onRequestPost({request,env}) {
  if(request.headers.get('Origin') !== new URL(request.url).origin) return reply({success:false,message:'Invalid origin.'},403);
  const invite=await session(request,env);
  if(!invite) return reply({success:false,message:'Please unlock the RSVP again.'},401);
  if(Date.now()>=Date.parse("2027-06-02T00:00:00+01:00")) return reply({success:false,message:"RSVP deadline has passed. Please contact Sam or Jamie."},403);
  let b;
  try { const raw=await request.text(); if(raw.length>24000) return reply({success:false},413); b=JSON.parse(raw); } catch {return reply({success:false,message:'Invalid form.'},400);}
  const valid=(x,max,required=false)=>typeof x==='string'&&x.length<=max&&(!required||!!x.trim());
  const bad=()=>reply({success:false,message:'Please check your contact details and guest choices.'},400);
  if(!b||!valid(b.email,254,true)||!/^\S+@\S+\.\S+$/.test(b.email)||!valid(b.phone,80,true)||!valid(b.songs,4000)||!Array.isArray(b.guests)||b.guests.length<1||b.guests.length>4) return bad();
  for(const g of b.guests){
    if(!g||!Number.isInteger(g.guest_id)||!['accepted','declined'].includes(g.attendance)) return bad();
    if(g.attendance==='accepted'&&(![g.starter,g.main,g.dessert].every(Number.isInteger)||g.starter<1||g.starter>4||g.main<5||g.main>8||g.dessert<9||g.dessert>12||!valid(g.dietary,2000)||![null,'red','white','either'].includes(g.wine))) return bad();
  }
  try {
    const db=env.DB;
    const {results}=await db.prepare("SELECT menu_option_id,course FROM menu_options WHERE is_active=1 AND menu_type IN ('adult','both')").all();
    const menu=new Map(results.map(r=>[r.menu_option_id,r.course]));
    for(const g of b.guests) if(g.attendance==='accepted'&&(menu.get(g.starter)!=='starter'||menu.get(g.main)!=='main'||menu.get(g.dessert)!=='dessert')) return bad();
    const {results:members}=await db.prepare('SELECT guest_id FROM guests WHERE rsvp_id=?').bind(invite.rsvp_id).all();
    if(members.length!==b.guests.length||new Set(b.guests.map(g=>g.guest_id)).size!==members.length||!b.guests.every(g=>members.some(m=>m.guest_id===g.guest_id)))return bad();
    const guard='EXISTS (SELECT 1 FROM invitations WHERE invitation_id=? AND invitation_code=?)';
    const auth=[invite.invitation_id,invite.invitation_code];
    const statements=[db.prepare(`UPDATE rsvps SET email=?,phone=?,song_requests=?,updated_at=CURRENT_TIMESTAMP WHERE rsvp_id=? AND ${guard}`).bind(b.email.trim(),b.phone.trim(),b.songs.trim(),invite.rsvp_id,...auth)];
    for(const g of b.guests){
      statements.push(db.prepare(`UPDATE guests SET attendance=? WHERE guest_id=? AND rsvp_id=? AND ${guard}`).bind(g.attendance,g.guest_id,invite.rsvp_id,...auth));
      if(g.attendance==='accepted')statements.push(db.prepare(`INSERT INTO meal_choices (guest_id,starter_id,main_id,dessert_id,dietary_requirements,wine_preference) SELECT guest_id,?,?,?,?,? FROM guests WHERE guest_id=? AND rsvp_id=? AND ${guard} ON CONFLICT(guest_id) DO UPDATE SET starter_id=excluded.starter_id,main_id=excluded.main_id,dessert_id=excluded.dessert_id,dietary_requirements=excluded.dietary_requirements,wine_preference=excluded.wine_preference`).bind(g.starter,g.main,g.dessert,g.dietary.trim(),g.wine,g.guest_id,invite.rsvp_id,...auth));
      else statements.push(db.prepare(`DELETE FROM meal_choices WHERE guest_id IN (SELECT guest_id FROM guests WHERE guest_id=? AND rsvp_id=?) AND ${guard}`).bind(g.guest_id,invite.rsvp_id,...auth));
    }
    statements.push(db.prepare('UPDATE invitations SET response_received_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE invitation_id=? AND invitation_code=?').bind(...auth));
    const saved=await db.batch(statements);
    if(!saved.at(-1).meta.changes)return reply({success:false,message:"Invitation changed. Please unlock again."},401);
    return reply({success:true});
  } catch {return reply({success:false,message:'Unable to save your RSVP. Please contact Sam or Jamie if the problem continues.'},500);}
}
