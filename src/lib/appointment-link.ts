// Accept only the scheduling destination, never arbitrary redirects.
// "appointment" abre o horario; "repetir" abre o agendamento do mesmo corte ("Ta na hora do corte").
export function appointmentLink(value:string|null){
 if(!value)return null;
 try{
  const u=new URL(value,'https://fio.invalid');
  if(u.origin!=='https://fio.invalid'||!/^\/(owner|barber|client)\/agenda$/.test(u.pathname))return null;
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const shop=u.searchParams.get('shopId');
  const repeat=u.pathname==='/client/agenda'?u.searchParams.get('repetir'):null;
  const id=repeat??u.searchParams.get('appointment');
  if(!id||!shop||!uuid.test(id)||!uuid.test(shop))return null;
  return `${u.pathname}?${repeat?'repetir':'appointment'}=${id}&shopId=${shop}`;
 }catch{return null;}
}
