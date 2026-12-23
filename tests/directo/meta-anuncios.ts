// Lectura de anuncios de Meta: a dónde lleva el enlace corto, cómo se cruza con el anuncio y cómo se lee la respuesta de la IA.
// Los números son los de anuncios reales (solo números de publicaciones, sin datos de clientes).
const { storyFromUrl, closestStory, igCodeOf } = await import('../../apps/server/src/athena/meta-ads.ts');
const { parseAdMatch } = await import('../../apps/server/src/athena/brain.ts');
let f = 0; const check = (n: string, c: boolean, x: unknown = '') => { console.log(`${c ? 'OK  ' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x).slice(0, 400)}`); if (!c) f++; };

// ── A dónde lleva el enlace corto ──
let s = storyFromUrl('https://www.facebook.com/story.php?story_fbid=122150809401477746&id=61594332388056&post_id=61594332388056_122150809401477746');
check('story.php: la página y la publicación', s?.pageId === '61594332388056' && s.storyId === '122150809401477746', s);
s = storyFromUrl('https://www.facebook.com/story.php?story_fbid=1154741510778127&id=61581793342095');
check('story.php sin post_id', s?.pageId === '61581793342095' && s.storyId === '1154741510778127', s);
s = storyFromUrl('https://www.facebook.com/61594332388056/posts/pfbid028ao95iAp1qyyWv3iupGV3kuzpByPejqjRdWKh4ezZBWvfKaUpPicRJcPide836mdl/');
check('/página/posts/…, también con pfbid', s?.pageId === '61594332388056' && s.storyId.startsWith('pfbid028'), s);
s = storyFromUrl('https://www.facebook.com/61594332388056/videos/1878059510025607/');
check('/página/videos/…', s?.storyId === '1878059510025607', s);
s = storyFromUrl('https://www.facebook.com/reel/1625567469091796/');
check('un reel: solo el número del video, sin página', s?.pageId === '' && s.storyId === '1625567469091796', s);
s = storyFromUrl('https://www.facebook.com/watch/?v=1154741510778127');
check('un video suelto (watch?v=)', s?.pageId === '' && s.storyId === '1154741510778127', s);
check('una dirección que no es de una publicación no se toma', storyFromUrl('https://www.facebook.com/login/') === null && storyFromUrl('no es una dirección') === null);

check('el código de una publicación de Instagram, con o sin la cuenta delante, y de un reel', igCodeOf('instagram.com/p/DfxIfZpsTTP') === 'DfxIfZpsTTP' && igCodeOf('https://www.instagram.com/tienda.co/p/Db8u0-VB_M/?x=1') === 'Db8u0-VB_M' && igCodeOf('https://www.instagram.com/reel/Cabc123/') === 'Cabc123' && igCodeOf('https://www.instagram.com/tienda.co/') === '' && igCodeOf('fb.me/abc') === '');

// ── El anuncio que le corresponde ──
// En los anuncios de Nacional, el número del anuncio en Meta es el del enlace más 6.000.000, con la misma terminación.
const creatives = [
  { story_id: '122150809407477746', name: 'tres camisetas' },
  { story_id: '122150808543477746', name: 'otra' },
  { story_id: '122153628051477746', name: 'polo' },
  { story_id: '1878059510025607', name: 'video' },
  { story_id: '122150809401999999', name: 'otra página' },
];
check('el anuncio más cercano con la misma terminación', closestStory('122150809401477746', creatives)?.name === 'tres camisetas', closestStory('122150809401477746', creatives));
check('otro del mismo lote', closestStory('122153628045477746', creatives)?.name === 'polo');
check('el número exacto gana', closestStory('1878059510025607', creatives)?.name === 'video');
check('muy lejos, aunque termine igual, no se toma', closestStory('122990000000477746', creatives) === null);
check('un pfbid solo se toma si coincide exacto', closestStory('pfbid028ao95i', creatives) === null);

// ── La respuesta de la IA ──
let m = parseAdMatch('{"producto": 2, "pagina": "Mega Ofertas", "seguridad": "alta", "nuevo": null, "motivo": "12 bóxers con medias"}');
check('producto, página y seguridad', m.product === 2 && m.page === 'Mega Ofertas' && m.confidence === 'alta' && m.fresh === null && m.reason === '12 bóxers con medias', m);
m = parseAdMatch('Aquí va: {"producto": null, "pagina": "", "seguridad": "media", "nuevo": {"nombre": "Reloj inteligente", "precio": "$79.900", "ofertas": "2 por $139.900"}, "motivo": "no está"}');
check('un producto nuevo, aunque el precio venga con signos', m.product === null && m.fresh?.name === 'Reloj inteligente' && m.fresh.price === 79900 && m.fresh.offers === '2 por $139.900', m);
m = parseAdMatch('{"producto": 0, "seguridad": "segurísima"}');
check('un número que no está en la lista o una seguridad rara quedan como «baja» y sin producto', m.product === null && m.confidence === 'baja', m);
check('si no hay JSON, no se decide nada', parseAdMatch('no sé').product === null && parseAdMatch('no sé').reason !== '');

// ── Límite de consultas de Meta: pasajero, no es un permiso vencido ──
const { isRateLimit } = await import('../../apps/server/src/athena/meta-ads.ts');
check('«demasiadas consultas a la cuenta» (80004, viene como OAuthException) es pasajero', isRateLimit({ code: 80004, message: 'There have been too many calls to this ad-account. Wait a bit and try again.' }));
check('los otros límites de Meta también', [4, 17, 32, 613, 80000, 80014].every((code) => isRateLimit({ code })) && isRateLimit({ code: 1, error_subcode: 2446079 }));
check('un permiso vencido o sin ads_read no es límite', !isRateLimit({ code: 190, message: 'Error validating access token' }) && !isRateLimit({ code: 10 }) && !isRateLimit({ code: 200 }));

// ── Semáforo de Meta: cada cuenta se frena sola el tiempo que Meta pide ──
{
  const { readUsage, pausedMinutes, clearPauses } = await import('../../apps/server/src/athena/meta-ads.ts');
  const tok = 'token-de-prueba-1234567890';
  clearPauses();
  readUsage(tok, '/act_111/adcreatives', new Headers({ 'x-business-use-case-usage': JSON.stringify({ '111': [{ type: 'ads_management', call_count: 100, total_cputime: 20, total_time: 30, estimated_time_to_regain_access: 12 }] }) }));
  check('si Meta dice «espera 12 min», esa cuenta queda frenada 12 min', pausedMinutes(tok, '111') === 12, pausedMinutes(tok, '111'));
  check('las otras cuentas siguen libres', pausedMinutes(tok, '222') === 0);
  readUsage(tok, '/act_222/adcreatives', new Headers({ 'x-business-use-case-usage': JSON.stringify({ '222': [{ type: 'ads_management', call_count: 90, total_cputime: 10, total_time: 10, estimated_time_to_regain_access: 0 }] }) }));
  check('al 90 % de uso se frena antes del bloqueo (5 min)', pausedMinutes(tok, '222') === 5, pausedMinutes(tok, '222'));
  readUsage(tok, '/act_333/adcreatives', new Headers({ 'x-business-use-case-usage': JSON.stringify({ '333': [{ type: 'ads_management', call_count: 30, total_cputime: 5, total_time: 5, estimated_time_to_regain_access: 0 }] }) }));
  check('con poco uso no se frena', pausedMinutes(tok, '333') === 0);
  readUsage(tok, '/act_444/adcreatives', new Headers({ 'x-business-use-case-usage': 'no es json' }));
  check('una cabecera rara no rompe nada', pausedMinutes(tok, '444') === 0);
  check('la pausa es por permiso: otro token no queda frenado', pausedMinutes('otro-token-abcdefghij', '111') === 0);
  readUsage(tok, '/me/adaccounts', new Headers({ 'x-app-usage': JSON.stringify({ call_count: 95, total_cputime: 1, total_time: 1 }) }));
  check('si la app entera va al tope, se frena todo el permiso', pausedMinutes(tok, '333') === 10, pausedMinutes(tok, '333'));
  clearPauses();
}

console.log(f ? `\n${f} FALLARON` : '\nTODO OK');
process.exit(f ? 1 : 0);
