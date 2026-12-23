// How a player looks in the broadcast view, by card id. One line each:
//   id  skin hair cut beard height [L] [tips=#colour] [band=#colour] [joy=kind]
//     skin 1..6 (light to dark); hair black dark brown ginger light blond grey; beard 0..9 (tenths); height in cm;
//     L: he works with his left foot; tips: a second hair colour; band: a hair band;
//     joy: how he celebrates a goal (Joy.KINDS), if he is known for it
//     cut  short, mop (longish, over the forehead), fade, buzz, bald, curly, afro, dreads, long, wild (long and curly),
//          bun, helmet
// Legends as they were at their best.
(function (root) {
  const TABLE = `
courtois 2 dark short 3 200
hakimi 4 black curly 7 181
vandijk 4 black bun 8 195
saliba 6 black fade 0 192
taa 4 black fade 2 180
rodri 2 dark short 2 191
bellingham 4 black fade 0 186 joy=spread
debruyne 1 ginger short 3 181
yamal 4 light curly 0 180 L
haaland 1 blond bun 0 195 L joy=slide
mbappe 5 black buzz 0 178 joy=folded
oblak 1 light short 7 188
theo 3 dark fade 7 184 L
kimminjae 3 black short 0 190
bastoni 2 dark short 3 190 L
davies 6 black fade 4 183 L
leekangin 3 black mop 0 173 L
rice 2 brown short 4 188
dejong 1 light short 0 181
bernardo 2 dark short 8 173 L
leao 5 black dreads 2 188 joy=dances
son 3 black mop 0 184 joy=camera
vinicius 5 black fade 2 176 joy=dances
kane 1 brown short 4 188 joy=punch
salah 4 black fade 8 175 L joy=spread
lautaro 3 black short 5 174
messi 2 brown short 8 170 L joy=sky
ronaldo 3 dark short 0 187 joy=siu
raphinha 4 black fade 3 176 L joy=dances
lewandowski 2 dark short 1 185 joy=sky
dembele 6 black fade 2 178 L
kvara 2 dark mop 7 183
saka 5 black fade 1 178 L joy=slide
alvarez 2 brown curly 1 170
osimhen 6 blond buzz 1 186
pedri 2 dark short 3 174
musiala 4 dark fade 0 184
wirtz 1 brown short 1 177
valverde 2 brown short 1 182
palmer 2 brown fade 0 185 L joy=cold
foden 1 dark fade 0 171 L
odegaard 1 light short 1 178 L
kimmich 1 light short 3 177
bruno 2 dark short 5 179
dias 2 dark short 5 187
gvardiol 1 dark short 7 185 L
marquinhos 4 black fade 2 183
rudiger 6 black buzz 5 190
kounde 5 black dreads 2 180
alisson 2 brown bun 9 193
donnarumma 2 dark short 7 196
terstegen 1 light short 5 187
emartinez 2 dark short 4 195
maignan 5 black fade 6 191
gyokeres 1 light short 4 187 joy=mask
isak 5 black fade 3 192
griezmann 1 brown short 2 176 L joy=dances
neymar 3 black fade 4 175 joy=dances
benzema 3 black buzz 8 185
luisdiaz 4 black curly 2 178
nicowilliams 5 black dreads 1 181 tips=#cfa55c
rodrygo 4 black fade 1 174 joy=dances
olise 5 black curly 1 184 L
doue 5 black curly 0 181
pulisic 1 brown short 4 177
hwangheechan 3 black short 0 177
thuram 5 black curly 5 192
nunez 3 dark bun 3 187
cunha 3 dark curly 5 183
modric 1 light long 1 172 band=#2a2724
vitinha 2 dark short 4 172
joaoneves 2 brown mop 0 174
macallister 1 ginger short 4 176
enzo 2 dark fade 1 178
caicedo 5 blond buzz 1 178
barella 2 brown short 3 175
olmo 2 blond fade 5 179
tchouameni 6 black fade 1 187
guler 2 dark mop 0 176 L
szoboszlai 2 dark mop 6 187
hwanginbeom 3 black mop 0 177
nunomendes 5 black fade 1 176 L
cubarsi 2 brown mop 0 184
huijsen 1 brown short 0 197
araujo 5 light buzz 3 188
dimarco 2 blond short 6 175 L
konate 6 black buzz 5 194
gabriel 4 black buzz 3 190 L
militao 4 black fade 3 186
upamecano 6 black buzz 3 186
reecejames 4 black fade 3 179
raya 2 dark short 5 183
ederson 3 dark fade 4 188 L
sommer 1 brown short 3 183
unaisimon 2 dark short 5 190
johyeonwoo 3 black mop 0 189
rashford 4 black fade 2 180 joy=temple
watkins 5 black fade 2 180
martinelli 3 dark short 1 178
barcola 5 light dreads 3 186
yildiz 2 dark mop 0 185
vlahovic 2 dark short 3 190 L
ekitike 5 black fade 1 189
sesko 1 brown short 1 195
guirassy 6 black fade 5 187
sane 4 brown bun 3 183 L
dybala 2 dark short 2 177 L joy=mask
lukaku 6 black buzz 4 191 L
suarez 3 black short 3 182
mbeumo 6 black bald 7 171 L
havertz 1 brown curly 2 193 L
mitoma 3 black mop 0 178
kubo 3 black short 0 173 L
ohhyeongyu 3 black short 0 186
semenyo 6 black dreads 5 185
lookman 6 black fade 3 174
casemiro 4 black fade 3 185
guimaraes 3 dark short 3 182
xhaka 2 dark fade 4 186 L
gundogan 3 black short 5 180
muller 1 brown short 1 185
mount 1 brown short 2 181
camavinga 6 black dreads 1 182 L
paqueta 3 dark short 5 180 L joy=dances
tonali 2 dark mop 4 181
calhanoglu 2 dark fade 4 178
xavisimons 4 dark bun 1 179
mainoo 5 black fade 0 175
rabiot 2 brown bun 4 191 L
kante 6 black buzz 1 168
endo 3 black mop 0 178
leejaesung 3 black short 0 180 L
rogers 4 black fade 2 187
walker 4 black buzz 3 183
stones 1 brown short 1 188
robertson 1 brown short 3 178 L
cancelo 3 dark curly 5 182
frimpong 6 black dreads 1 172
grimaldo 2 dark short 4 171 L
vandeven 1 brown mop 1 193 L
romero 2 dark short 5 185
lisandro 2 dark short 3 175 L
deligt 1 blond short 1 189
tah 5 black fade 5 195
carvajal 2 dark short 8 173
cucurella 2 dark wild 3 173 L
calafiori 2 brown long 3 188 L
ramos 2 brown short 9 184
seolyoungwoo 3 black mop 0 180
timber 5 black fade 2 179
neuer 1 light short 1 193
szczesny 1 brown short 3 196
onana 6 black curly 3 190
verbruggen 1 light short 0 193
diogocosta 2 dark short 4 186
kobel 2 brown mop 4 195
pickford 1 light short 1 185 L
vicario 2 brown short 6 194
kimseunggyu 3 black short 0 187
joangarcia 2 dark short 3 191
garnacho 3 dark fade 0 180
doku 6 black dreads 1 173
kudus 6 black curly 2 177 L
bowen 1 blond short 4 175 L
gakpo 4 black fade 4 193
jesus 4 black fade 1 175
nkunku 5 black bun 4 175
kolomuani 6 black fade 3 187
oyarzabal 2 dark short 4 181 L
coman 5 black fade 2 181
gnabry 5 black fade 3 176
jdavid 6 black curly 1 180
retegui 2 dark short 3 186
mane 6 black fade 1 174
mahrez 3 black fade 5 179 L
grealish 1 brown mop 3 180 band=#2a2724
chiesa 2 brown short 3 175
hojlund 1 blond short 0 191 L
nicojackson 6 black fade 0 187
minamino 3 black mop 0 174
baejunho 3 black mop 0 180
choguesung 3 black mop 0 189
yangminhyeok 3 black mop 0 173
gavi 2 brown mop 0 173
zubimendi 2 brown short 2 181
merino 2 dark short 5 189 L
gravenberch 5 black fade 1 190
mctominay 1 brown short 1 191
koopmeiners 1 blond short 1 184 L
maddison 1 brown short 5 175
depaul 2 blond fade 5 180
pavlovic 2 dark curly 1 188
zaireemery 5 black curly 1 178
eriksen 1 light short 3 182
pogba 6 light buzz 3 191 joy=dances
milinkovic 2 dark short 5 191
goretzka 1 brown short 5 189
kamada 3 black mop 1 184
castrop 2 dark mop 0 177
honghyunseok 3 black mop 0 177 L
paikseungho 3 black short 0 180
wharton 1 brown short 3 182 L
porro 2 dark short 3 173
akanji 4 black bun 2 188
pavard 1 dark curly 2 186
guehi 6 black fade 3 182
pacho 5 black fade 1 188 L
hincapie 3 dark curly 1 184 L
dilorenzo 2 dark short 5 183
balde 5 black curly 0 175 L
trippier 1 brown short 2 173
skriniar 1 dark short 5 188
yoro 5 black fade 0 190
colwill 4 black fade 2 187 L
leehanbeom 3 black short 0 188
bounou 3 dark curly 3 192 L
mamardashvili 2 dark short 6 197
svilar 1 brown short 3 189
chevalier 2 brown short 4 189
navas 3 dark short 4 185
suzuki 4 black curly 0 190
pele 6 black short 0 173 joy=punch
maradona 3 black afro 1 167 L joy=punch
cruyff 1 brown long 0 178 joy=oneArm
r9 4 black bald 0 183 joy=plane
henry 5 black buzz 3 188 joy=slide
vanbasten 1 brown short 0 188 joy=oneArm
eusebio 5 black short 0 175
gerdmuller 1 dark mop 1 176 joy=punch
romario 4 black short 0 168
ronaldinho 5 black long 3 181 band=#f2ede2 joy=dances
best 1 dark long 4 175
distefano 1 blond buzz 0 178
puskas 2 dark short 0 172 L
shevchenko 1 light short 0 183
baggio 2 dark bun 3 174
ibrahimovic 2 dark bun 5 195 joy=spread
rooney 1 brown buzz 3 176 joy=spread
drogba 6 black dreads 3 189 band=#f2ede2 joy=slide
raul 2 dark mop 0 180 L
chabumkun 3 black mop 0 178
etoo 6 black buzz 0 180
batistuta 2 light long 4 185 joy=spread
shearer 1 brown short 0 183 joy=oneArm
figo 3 dark mop 1 180
zidane 2 dark bald 2 185
platini 2 brown curly 0 178
xavi 2 dark short 1 170
iniesta 1 brown buzz 1 171
matthaus 1 brown short 0 174
kaka 2 dark short 0 186 joy=sky
gerrard 1 brown short 1 183 joy=slide
lampard 2 dark short 1 184 joy=sky
pirlo 2 brown long 7 177
scholes 1 ginger short 2 168
zico 2 light mop 0 172
charlton 1 blond bald 0 173
parkjisung 3 black mop 0 178 joy=stroll
seedorf 6 black dreads 1 176
vieira 6 black buzz 2 192
beckham 1 blond mop 3 183 joy=spread
nedved 1 blond long 0 177
beckenbauer 1 dark curly 0 181
maldini 2 dark long 2 186
baresi 2 brown curly 0 176
bobbymoore 1 blond short 0 178
cafu 5 black short 0 176
robertocarlos 5 black bald 0 168 L
cannavaro 2 dark buzz 2 176
puyol 2 brown wild 1 178
nesta 2 dark long 3 187
terry 1 brown short 1 187
ferdinand 4 black buzz 1 189
lahm 1 brown short 0 170
hongmyungbo 3 black short 0 181 joy=plane
desailly 6 black buzz 1 185
lthuram 6 black bald 1 185
yashin 1 brown short 0 189
buffon 2 dark mop 3 192
casillas 2 brown short 1 182
kahn 1 blond mop 0 188
schmeichel 1 blond short 0 193
zoff 2 dark short 0 182
banks 1 brown short 0 185
vandersar 1 light short 0 197
cech 1 brown helmet 0 196 L
leewoonjae 3 black short 0 182
`;
  const PLAIN = { skin: 3, hair: 'dark', cut: 'short', beard: 0, h: 182, foot: 1 }; // a card without a line of its own
  const LIST = {};
  for (const line of TABLE.trim().split('\n')) {
    const [id, skin, hair, cut, beard, h, ...more] = line.split(' ');
    const look = { skin: +skin, hair, cut, beard: +beard / 10, h: +h, foot: more.includes('L') ? 0 : 1 };
    for (const m of more) { const [k, v] = m.split('='); if (v) look[k] = v; }
    LIST[id] = look;
  }
  // the man in black: one of a few, by the match
  const REFEREES = [
    { skin: 3, hair: 'dark', cut: 'short', beard: 0, h: 180, foot: 1 }, { skin: 1, hair: 'grey', cut: 'short', beard: 0, h: 184, foot: 1 }, { skin: 5, hair: 'black', cut: 'buzz', beard: 0.2, h: 182, foot: 1 },
    { skin: 2, hair: 'dark', cut: 'bald', beard: 0.3, h: 186, foot: 1 }, { skin: 3, hair: 'black', cut: 'mop', beard: 0, h: 177, foot: 1 },
  ];

  const api = { get: (id) => LIST[id] || PLAIN, has: (id) => id in LIST, referee: (seed) => REFEREES[(seed >>> 0) % REFEREES.length], CUTS: ['short', 'mop', 'fade', 'buzz', 'bald', 'curly', 'afro', 'dreads', 'long', 'wild', 'bun', 'helmet'], HAIR: ['black', 'dark', 'brown', 'ginger', 'light', 'blond', 'grey'] };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Looks = api;
})(typeof window !== 'undefined' ? window : globalThis);
