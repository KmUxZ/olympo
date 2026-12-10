# Reporte de ventas del día por página: Athena, vendedores y total.
# Lee las dos hojas de respuestas del formulario (País y Bogotá, y Oficina) tal como las ve cualquiera con el enlace.
# El de cada hora lo manda el servidor (apps/server/src/athena/sales-report.ts); este queda para sacarlo a mano. El repositorio es público, así que aquí no va
# ningún dato privado: las hojas y el token del bot llegan por secretos de GitHub (HOJAS_VENTAS y TELEGRAM_TOKEN)
# o, en un computador, por archivos de la carpeta data/reportes, que no se sube. En GitHub tampoco se imprimen cifras.
# Uso: python -I reporte-ventas.py                      → ventas de hoy (hora de Colombia), en texto
#      python -I reporte-ventas.py 2026-12-08           → ventas de ese día
#      python -I reporte-ventas.py --imagen reporte.png → además dibuja el reporte como imagen
#      python -I reporte-ventas.py --enviar             → dibuja la imagen y la manda al grupo de Telegram con el bot
#      python -I reporte-ventas.py --chats              → lista los grupos que ve el bot, con su número
# Si en el grupo de Telegram hay mensajes de hoy que empiezan por /ventas con los reportes de los vendedores
# («VENTAS THE BASIC: 5»), la imagen lleva además la columna «Reportado» al lado de lo que hay en la hoja.
import collections
import csv
import base64
import datetime
import html
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

sys.stdout.reconfigure(encoding='utf-8')  # con -I Python no lee PYTHONIOENCODING y Windows escribiría en cp1252

EN_GITHUB = bool(os.environ.get('GITHUB_ACTIONS'))
# Carpeta con los datos privados cuando se corre en un computador.
LOCAL = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), 'data', 'reportes')


def privado(variable, archivo):
    """Un dato privado: del entorno (GitHub) o del archivo local. Vacío si no está."""
    valor = os.environ.get(variable, '').strip()
    if valor:
        return valor
    try:
        with open(os.path.join(LOCAL, archivo), encoding='utf-8-sig') as f:
            return f.read().strip()
    except FileNotFoundError:
        return ''


def hojas():
    """HOJAS_VENTAS trae las dos hojas separadas por coma, País y Bogotá primero: «id:pestaña,id»."""
    partes = [p.strip() for p in privado('HOJAS_VENTAS', 'hojas.txt').split(',') if p.strip()]
    if len(partes) != 2 or not all(re.fullmatch(r'[A-Za-z0-9_-]{20,}(:\d+)?', p) for p in partes):
        raise SystemExit('FALTA_CONFIGURAR: HOJAS_VENTAS debe traer las dos hojas, «id:pestaña,id»')
    return [(nombre, *(p.split(':') + [''])[:2]) for nombre, p in zip(('País y Bogotá', 'Oficina'), partes)]


HOJAS = hojas()
# Páginas que los vendedores escriben de varias formas.
ALIAS = {'Basico Club': 'Basicos Club', 'Basicas Club': 'Basicos Club', 'Basico Store': 'Basicas Store', 'Oulet Colombia': 'Outlet Colombia',
         'Estampadas': 'Estampados', 'Hoodies': 'Hoodies Store', 'Ahorro Express Nike': 'Ahorro Express', 'Femme': 'Femme Collection'}
# Los reportes pegados en el grupo con menos de estos minutos entre uno y otro cuentan como una sola tanda.
TANDA_MIN = 15

ahora = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=5)
args = sys.argv[1:]
enviar = '--enviar' in args
imagen = args[args.index('--imagen') + 1] if '--imagen' in args else ''
fechas = [a for a in args if re.fullmatch(r'\d{4}-\d{2}-\d{2}', a)]
dia = datetime.date.fromisoformat(fechas[0]) if fechas else ahora.date()
solo_chats = '--chats' in args
# Para probar sin Telegram: un archivo con los reportes de los vendedores tal como se pegarían en el grupo.
archivo_reportes = args[args.index('--reportes') + 1] if '--reportes' in args else ''
sig = dia + datetime.timedelta(days=1)


def abrir(req, espera):
    """Abre la dirección y reintenta si la conexión se corta (no si el servidor contesta con un error)."""
    for intento in range(3):
        try:
            return urllib.request.urlopen(req, timeout=espera)
        except urllib.error.HTTPError:
            raise
        except (urllib.error.URLError, OSError):
            if intento == 2:
                raise
            time.sleep(4)


def filas(hoja_id, gid):
    q = {'tqx': 'out:csv', 'headers': '1', 'tq': f"select * where A >= datetime '{dia} 00:00:00' and A < datetime '{sig} 00:00:00'"}
    if gid:
        q['gid'] = gid
    req = urllib.request.Request(f'https://docs.google.com/spreadsheets/d/{hoja_id}/gviz/tq?{urllib.parse.urlencode(q)}', headers={'User-Agent': 'Mozilla/5.0'})
    with abrir(req, 30) as res:
        if 'csv' not in res.headers.get('Content-Type', ''):
            raise SystemExit('La hoja no se pudo leer (no devolvió datos).')
        return list(csv.reader(io.StringIO(res.read().decode('utf-8'))))


def celular(texto):
    d = re.sub(r'\D', '', texto)
    return d[-10:] if len(d) >= 10 else ''


athena, vendedores, por_hoja = collections.Counter(), collections.Counter(), {}
celulares, ultima = collections.Counter(), ''
for nombre, hoja_id, gid in HOJAS:
    datos = filas(hoja_id, gid)
    cab = [c.upper() for c in datos[0]] if datos else []
    col = lambda *pref: next((i for i, c in enumerate(cab) if c.startswith(pref)), -1)
    v, p, c1, c2 = col('VENDEDOR'), col('PÁGINA', 'PAGINA'), col('CELULAR 1'), col('CELULAR 2')
    if v < 0 or p < 0:
        raise RuntimeError(f'la hoja {nombre} no trae las columnas de vendedor o página')
    a = n = 0
    for f in datos[1:]:
        pagina = ' '.join(f[p].split()).title() or 'Sin página'
        pagina = ALIAS.get(pagina, pagina)
        es_athena = f[v].strip().lower() == 'athena'
        (athena if es_athena else vendedores)[pagina] += 1
        a += es_athena
        n += 1
        for k in {celular(f[c1]) if c1 >= 0 else '', celular(f[c2]) if c2 >= 0 else ''} - {''}:
            celulares[k] += 1
        hora = f[0].split()[1] if ' ' in f[0] else ''
        ultima = max(ultima, hora.zfill(8))
    por_hoja[nombre] = (a, n - a)

ta, tv = sum(athena.values()), sum(vendedores.values())
repetidos = sum(1 for n in celulares.values() if n > 1)
corte = ahora.strftime('%I:%M %p').lstrip('0').lower().replace('am', 'a. m.').replace('pm', 'p. m.') if dia == ahora.date() else 'día completo'
if not EN_GITHUB:  # los registros de GitHub son públicos: allá no se imprimen cifras
    print(f'VENTAS {dia.day}/{dia.month}/{dia.year} · corte {corte}')
    print(f'Athena {ta} · Vendedores {tv} · Total {ta + tv}')
    print()
    print('Página: Athena / Vendedores / Total')
    for pag in sorted(set(athena) | set(vendedores), key=lambda k: (-(athena[k] + vendedores[k]), k)):
        print(f'{pag}: {athena[pag]} / {vendedores[pag]} / {athena[pag] + vendedores[pag]}')
    print()
    for nombre, (a, o) in por_hoja.items():
        print(f'{nombre}: Athena {a}, vendedores {o}')
    print(f'Celulares repetidos hoy: {repetidos}' if dia == ahora.date() else f'Celulares repetidos ese día: {repetidos}')
    if ultima:
        print(f'Última fila: {ultima[:5].lstrip("0") or "0"}')


# ── Telegram ──────────────────────────────────────────────────────────────────────────────────────
# El token del bot nunca va en el código: llega por el secreto TELEGRAM_TOKEN o por el archivo local.


def telegram(metodo, campos=None, foto=None):
    token = privado('TELEGRAM_TOKEN', 'telegram-token.txt')
    if not re.fullmatch(r'\d+:[A-Za-z0-9_-]+', token):
        raise SystemExit('FALTA_CONFIGURAR: no está el token del bot (TELEGRAM_TOKEN) o no tiene la forma de un token')
    borde = '----olympo' + os.urandom(8).hex()
    partes = []
    for k, v in (campos or {}).items():
        partes.append(f'--{borde}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    if foto:
        with open(foto, 'rb') as f:
            partes.append(f'--{borde}\r\nContent-Disposition: form-data; name="photo"; filename="reporte.png"\r\nContent-Type: image/png\r\n\r\n'.encode() + f.read() + b'\r\n')
    partes.append(f'--{borde}--\r\n'.encode())
    # Sin campos ni foto es una consulta: va sin cuerpo, porque Telegram no acepta un formulario vacío.
    req = urllib.request.Request(f'https://api.telegram.org/bot{token}/{metodo}', data=b''.join(partes), headers={'Content-Type': f'multipart/form-data; boundary={borde}'}) if campos or foto else urllib.request.Request(f'https://api.telegram.org/bot{token}/{metodo}')
    try:
        with abrir(req, 60) as res:
            return json.load(res)['result']
    except urllib.error.HTTPError as e:
        # El error de Telegram no lleva el token; la dirección sí, por eso no se imprime.
        try:
            motivo = json.load(e).get('description', e.code)
        except ValueError:
            motivo = e.code
        raise SystemExit(f'Telegram no aceptó «{metodo}»: {motivo}')


# ── Lo que reportan los vendedores ────────────────────────────────────────────────────────────────
# Los vendedores mandan por WhatsApp cuántas ventas llevan por página («VENTAS THE BASIC: 5»). Quien recibe esos mensajes
# los pega en el grupo de Telegram empezando por /ventas, y aquí se suman para compararlos con lo que hay en las hojas.


def leer_reportes(texto):
    """Suma por página las líneas «VENTAS <página>: <número>»; puede venir más de una en la misma línea."""
    cuenta = collections.Counter()
    # El comando no es parte del reporte: pegado al número de la línea anterior, esa línea se perdía.
    texto = re.sub(r'/ventas(@\w+)?', ' ', texto, flags=re.I)
    for trozo in re.split(r'\bVENTAS?\b', ' '.join(texto.upper().split()))[1:]:
        m = re.fullmatch(r'\s*([^:\d]+?)\s*:?\s*(\d{1,4})?\s*', trozo)
        if not m or not m.group(2):
            continue  # sin número: esa página no lleva ventas
        pagina = ' '.join(m.group(1).split()).title()
        cuenta[ALIAS.get(pagina, pagina)] += int(m.group(2))
    return cuenta


def reportes_del_grupo(chat):
    """La última tanda de mensajes /ventas de hoy en el grupo: (ventas por página, hora del último mensaje)."""
    def de_hoy(u):
        m = u.get('message') or {}
        return (datetime.datetime.fromtimestamp(m.get('date', 0), datetime.timezone.utc) - datetime.timedelta(hours=5)).date() == dia

    novedades = telegram('getUpdates?limit=100')
    if len(novedades) >= 90:
        # Telegram guarda como mucho 100 sin confirmar y entrega las más viejas: se confirman las de días pasados.
        desde = next((u['update_id'] for u in novedades if de_hoy(u)), novedades[-1]['update_id'] + 1)
        novedades = telegram(f'getUpdates?limit=100&offset={desde}')
    mensajes = sorted(
        (u['message']['date'], u['message']['text']) for u in novedades
        if de_hoy(u) and str(u['message'].get('chat', {}).get('id')) == str(chat) and re.match(r'/ventas\b', u['message'].get('text', ''), re.I))
    if not mensajes:
        return collections.Counter(), ''
    tanda = [mensajes[-1]]
    for m in reversed(mensajes[:-1]):
        if tanda[0][0] - m[0] > TANDA_MIN * 60:
            break
        tanda.insert(0, m)
    hora = datetime.datetime.fromtimestamp(tanda[-1][0], datetime.timezone.utc) - datetime.timedelta(hours=5)
    return leer_reportes(' '.join(t for _, t in tanda)), hora.strftime('%I:%M %p').lstrip('0').lower().replace('am', 'a. m.').replace('pm', 'p. m.')


reportado, hora_reporte = collections.Counter(), ''
if archivo_reportes:
    with open(archivo_reportes, encoding='utf-8-sig') as f:
        reportado, hora_reporte = leer_reportes(f.read()), 'prueba'
elif (imagen or enviar) and dia == ahora.date() and privado('TELEGRAM_TOKEN', 'telegram-token.txt') and privado('TELEGRAM_CHAT', 'telegram-chat.txt'):
    try:
        reportado, hora_reporte = reportes_del_grupo(privado('TELEGRAM_CHAT', 'telegram-chat.txt'))
    except SystemExit:
        pass  # el servidor de OLYMPO está leyendo el grupo: este reporte sale sin la columna «Reportado»
tr = sum(reportado.values())
if reportado and not EN_GITHUB:
    print(f'\nReportado por los vendedores ({hora_reporte}): {tr}')
    for pag, n in reportado.most_common():
        print(f'{pag}: {n} (en hoja {vendedores[pag]})')


# ── Imagen ────────────────────────────────────────────────────────────────────────────────────────
NAVEGADORES = [r'C:\Program Files\Google\Chrome\Application\chrome.exe', r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe', r'C:\Program Files\Microsoft\Edge\Application\msedge.exe']
ANCHO, FILA = 720, 46


def dibujar(destino):
    paginas = sorted(set(athena) | set(vendedores) | set(reportado), key=lambda k: (-(athena[k] + vendedores[k]), -reportado[k], k))
    tope = max([athena[k] + vendedores[k] for k in paginas] or [1])
    # Lo reportado y lo que falta por subir van aparte, después del total: no se suman. Lo que falta va en ámbar.
    falta = lambda k: max(0, reportado[k] - vendedores[k])
    faltan = sum(falta(k) for k in paginas)
    rep = (lambda k: f'<td class="rep sep">{reportado[k] or "·"}</td><td class="{"dif" if falta(k) else "rep"}">{falta(k) or "·"}</td>') if reportado else (lambda k: '')
    ant = ' ant' if reportado else ''
    cuerpo = ''.join(
        f'<tr><td class="pag">{html.escape(k)}<i style="width:{round(100 * (athena[k] + vendedores[k]) / tope)}%"></i></td>'
        f'<td class="a">{athena[k] or "·"}</td><td>{vendedores[k] or "·"}</td><td class="t{ant}">{athena[k] + vendedores[k]}</td>{rep(k)}</tr>' for k in paginas)
    col_vend = 'En hoja' if reportado else 'Vendedores'
    th_rep = '<th class="amb sep">Reportado</th><th class="amb">Faltan</th>' if reportado else ''
    td_rep = f'<td class="rep sep">{tr}</td><td class="{"dif" if faltan else "rep"}">{faltan}</td>' if reportado else ''
    pie_rep = f'<br>Total = Athena + en hoja. Reportado ({hora_reporte}) es lo que dijeron en el grupo y no se suma;<br>Faltan = reportadas que aún no están en la hoja.' if reportado else ''
    ancho_num = 88 if reportado else 110
    hojas = ' &nbsp;·&nbsp; '.join(f'{html.escape(n)}: Athena {a}, vendedores {o}' for n, (a, o) in por_hoja.items())
    alto = 236 + 44 + FILA * len(paginas) + 58 + 96 + (48 if reportado else 0)
    doc = f"""<!doctype html><meta charset="utf-8"><style>
*{{box-sizing:border-box;margin:0}} html,body{{width:{ANCHO}px;height:{alto}px;overflow:hidden}}
body{{background:radial-gradient(900px 420px at 85% -10%,#12233d 0%,#080b14 60%);color:#ece7da;font:17px "Segoe UI","Noto Sans","DejaVu Sans",sans-serif;padding:30px 34px}}
.sup{{color:#6fd3ff;font:600 13px "Segoe UI";letter-spacing:.22em;text-transform:uppercase}}
h1{{font:600 30px "Palatino Linotype",Georgia,serif;letter-spacing:.04em;margin:6px 0 2px}}
.corte{{color:#98a2b6;font-size:15px}}
.kpis{{display:flex;gap:12px;margin:20px 0 22px}}
.kpi{{flex:1;background:#111828;border:1px solid rgb(111 211 255/16%);border-radius:14px;padding:12px 16px;height:86px}}
.kpi b{{display:block;font:700 34px "Segoe UI";line-height:1.1}} .kpi span{{color:#98a2b6;font-size:13px;letter-spacing:.12em;text-transform:uppercase}}
.kpi.tot{{border-color:#6fd3ff;box-shadow:0 0 24px rgb(111 211 255/18%)}} .kpi.tot b{{color:#6fd3ff}}
table{{width:100%;border-collapse:collapse}}
th{{height:44px;color:#98a2b6;font:600 12px "Segoe UI";letter-spacing:.14em;text-transform:uppercase;text-align:right;border-bottom:1px solid rgb(111 211 255/30%)}}
th:first-child,td:first-child{{text-align:left}}
td{{height:{FILA}px;text-align:right;border-bottom:1px solid rgb(255 255 255/7%);font-variant-numeric:tabular-nums;width:{ancho_num}px;color:#c9cfdb}}
td.dif{{color:#f0b35a;font-weight:700}} td.rep{{color:#98a2b6}} th.amb{{color:#f0b35a}} .sep{{border-left:1px solid rgb(240 179 90/35%)}} .ant{{padding-right:10px}}
tr.total td.rep{{color:#98a2b6}} tr.total td.dif{{color:#f0b35a}}
td.pag{{width:auto;white-space:nowrap;position:relative;color:#ece7da;font-weight:600}}
td.pag i{{position:absolute;left:0;bottom:6px;height:3px;border-radius:2px;background:linear-gradient(90deg,#6fd3ff,rgb(111 211 255/15%))}}
td.t{{color:#fff;font-weight:700}}
tr.total td{{height:58px;border-bottom:0;border-top:1px solid rgb(111 211 255/45%);font-weight:700;font-size:19px;color:#fff}} tr.total td.t{{color:#6fd3ff}}
.pie{{color:#98a2b6;font-size:13.5px;line-height:1.7;margin-top:14px}}
</style>
<div class="sup">Olympo · Athena</div>
<h1>Ventas del {dia.day}/{dia.month}/{dia.year}</h1>
<div class="corte">Corte: {corte}</div>
<div class="kpis"><div class="kpi"><span>Athena</span><b>{ta}</b></div><div class="kpi"><span>Vendedores</span><b>{tv}</b></div><div class="kpi tot"><span>Total</span><b>{ta + tv}</b></div></div>
<table><tr><th>Página</th><th>Athena</th><th>{col_vend}</th><th class="{ant}">Total</th>{th_rep}</tr>{cuerpo}
<tr class="total"><td>Total</td><td>{ta}</td><td>{tv}</td><td class="t{ant}">{ta + tv}</td>{td_rep}</tr></table>
<div class="pie">{hojas}<br>Celulares repetidos: {repetidos}{f" &nbsp;·&nbsp; Última fila: {ultima[:5]}" if ultima else ""}{pie_rep}</div>"""
    # Se prueba cada navegador instalado hasta que uno deje la imagen: a veces uno no la escribe (por ejemplo Edge
    # cuando ya está abierto) y no avisa.
    navegadores = [n for n in NAVEGADORES if os.path.exists(n)] + [n for n in (shutil.which('google-chrome'), shutil.which('chromium'), shutil.which('chromium-browser')) if n]
    if not navegadores:
        raise RuntimeError('no hay Chrome ni Edge para dibujar la imagen')
    destino = os.path.abspath(destino)
    for nav in navegadores:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            pagina = os.path.join(tmp, 'reporte.html')
            with open(pagina, 'w', encoding='utf-8') as f:
                f.write(doc)
            if os.path.exists(destino):
                os.remove(destino)
            try:
                subprocess.run([nav, '--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--no-first-run', f'--user-data-dir={os.path.join(tmp, "perfil")}', '--force-device-scale-factor=2',
                                f'--window-size={ANCHO},{alto}', f'--screenshot={destino}', 'file:///' + pagina.replace('\\', '/')], timeout=90, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            except (subprocess.TimeoutExpired, OSError):
                continue
        if os.path.exists(destino) and os.path.getsize(destino) >= 5000:
            break
    else:
        raise RuntimeError('la imagen no se pudo dibujar con ningún navegador')
    return destino


if imagen or enviar:
    ruta = dibujar(imagen or os.path.join(tempfile.gettempdir(), 'reporte-ventas.png'))
    if not EN_GITHUB:
        print(f'\nImagen: {ruta}')
    if enviar:
        chat = privado('TELEGRAM_CHAT', 'telegram-chat.txt')
        if not chat:
            raise SystemExit('FALTA_CONFIGURAR: no está el grupo de Telegram (TELEGRAM_CHAT)')
        telegram('sendPhoto', {'chat_id': chat, 'caption': f'Ventas {dia.day}/{dia.month} · corte {corte}\nAthena {ta} · Vendedores {tv} · Total {ta + tv}' + (f'\nReportado por los vendedores: {tr}' if reportado else '')}, ruta)
        print('Enviado a Telegram.')

if solo_chats:
    # Grupos donde el bot ha recibido algo hace poco: sirve para saber el número del grupo nuevo.
    vistos = {}
    for u in telegram('getUpdates?limit=100'):
        for k in ('message', 'my_chat_member', 'channel_post'):
            c = (u.get(k) or {}).get('chat')
            if c:
                vistos[c['id']] = (c.get('type', ''), c.get('title') or c.get('first_name') or '')
    print('\nChats que ve el bot:')
    for cid, (tipo, titulo) in vistos.items():
        print(f'  {cid} · {tipo} · {titulo}')
    if not vistos:
        print('  (ninguno: escribe un mensaje en el grupo después de agregar el bot)')
