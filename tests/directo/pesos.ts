// Casillas de pesos (apps/web/src/lib/format.ts): el punto separa miles, no decimales.
const { pesosDigits, withDots } = await import('../../apps/web/src/lib/format.ts');
let f = 0; const check = (n: string, got: string, want: string) => { console.log(`${got === want ? 'OK  ' : 'FAIL'} ${n} ${got === want ? '' : got + ' != ' + want}`); if (got !== want) f++; };
for (const [text, want] of [['99900', '99900'], ['99.900', '99900'], ['170.000', '170000'], ['$ 1.250.000', '1250000'], ['99,900', '99900'], ['99.900,00', '99900'], ['99900.00', '99900'], ['99.90', '9990'], ['099', '99'], ['0', '0'], ['', ''], ['abc', '']]) check(`«${text}» se guarda como ${want || 'vacío'}`, pesosDigits(text), want);
for (const [d, want] of [['', ''], ['900', '900'], ['9990', '9.990'], ['99900', '99.900'], ['1250000', '1.250.000']]) check(`${d || 'vacío'} se muestra «${want}»`, withDots(d), want);
let typed = ''; for (const ch of '170.000') typed = withDots(pesosDigits(typed + ch));
check('escribir 170.000 tecla por tecla', typed, '170.000');
console.log(f ? `${f} FALLAS` : 'TODO OK'); process.exit(f ? 1 : 0);
