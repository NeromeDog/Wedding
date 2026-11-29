import { isAuthenticated } from './rsvp-auth.js';
const reply = (data,status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
export async function onRequestPost({request,env}) {
  if(request.headers.get('Origin') !== new URL(request.url).origin) return reply({success:false,message:'Invalid origin.'},403);
  if(!await isAuthenticated(request,env)) return reply({success:false,message:'Please unlock the RSVP again.'},401);
  let b;
  try { const raw=await request.text(); if(raw.length>24000) return reply({success:false},413); b=JSON.parse(raw); } catch {return reply({success:false,message:'Invalid form.'},400);}
  const valid=(x,max,required=false)=>typeof x==='string'&&x.length<=max&&(!required||!!x.trim());
  const bad=()=>reply({success:false,message:'Please check your contact details and guest choices.'},400);
  if(!b||!valid(b.email,254,true)||!/^\S+@\S+\.\S+$/.test(b.email)||!valid(b.phone,80,true)||!valid(b.songs,4000)||!Array.isArray(b.guests)||b.guests.length<1||b.guests.length>4) return bad();
  for(const g of b.guests){
    if(!g||!valid(g.name,200,true)||!['accepted','declined'].includes(g.attendance)) return bad();
    if(g.attendance==='accepted'&&(![g.starter,g.main,g.dessert].every(Number.isInteger)||g.starter<1||g.starter>4||g.main<5||g.main>8||g.dessert<9||g.dessert>12||!valid(g.dietary,2000)||![null,'red','white','either'].includes(g.wine))) return bad();
  }
  try {
    const db=env.DB;
    const {results}=await db.prepare("SELECT menu_option_id,course FROM menu_options WHERE is_active=1 AND menu_type IN ('adult','both')").all();
    const menu=new Map(results.map(r=>[r.menu_option_id,r.course]));
    for(const g of b.guests) if(g.attendance==='accepted'&&(menu.get(g.starter)!=='starter'||menu.get(g.main)!=='main'||menu.get(g.dessert)!=='dessert')) return bad();
    const statements=[db.prepare('INSERT INTO rsvps (lead_guest_name,email,phone,song_requests) VALUES (?,?,?,?)').bind(b.guests[0].name.trim(),b.email.trim(),b.phone.trim(),b.songs.trim())];
    // Each guest insert sets last_insert_rowid; a meal uses that same integer as its primary key.
    for(const [i,g] of b.guests.entries()){
      const parent=i===0?'last_insert_rowid()':'(SELECT rsvp_id FROM guests WHERE guest_id=last_insert_rowid())';
      statements.push(db.prepare(`INSERT INTO guests (rsvp_id,full_name,is_lead_guest,attendance,is_child) VALUES (${parent},?,?,?,0)`).bind(g.name.trim(),i===0?1:0,g.attendance));
      if(g.attendance==='accepted') statements.push(db.prepare('INSERT INTO meal_choices (guest_id,starter_id,main_id,dessert_id,dietary_requirements,wine_preference) VALUES (last_insert_rowid(),?,?,?,?,?)').bind(g.starter,g.main,g.dessert,g.dietary.trim(),g.wine));
    }
    await db.batch(statements);
    return reply({success:true});
  } catch {return reply({success:false,message:'Unable to save your RSVP. Please contact Sam or Jamie if the problem continues.'},500);}
}
