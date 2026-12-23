// How a player looks in the broadcast view, by card id:
//   skin 1..6 (light to dark), hair (colour) and cut, tips (a second hair colour), beard 0..1, h (cm), foot (the one
//   he works with: 0 left, 1 right)
// Cards that are not in the list yet get one plain look.
(function (root) {
  const LIST = {
    courtois: { skin: 2, hair: 'dark', cut: 'short', beard: 0.35, h: 200 },
    hakimi: { skin: 4, hair: 'black', cut: 'curly', beard: 0.75, h: 181 },
    vandijk: { skin: 4, hair: 'black', cut: 'bun', beard: 0.85, h: 195 },
    saliba: { skin: 6, hair: 'black', cut: 'fade', h: 192 },
    taa: { skin: 4, hair: 'black', cut: 'fade', beard: 0.6, h: 180 },
    rodri: { skin: 2, hair: 'dark', cut: 'short', beard: 0.2, h: 191 },
    bellingham: { skin: 4, hair: 'black', cut: 'fade', h: 186 },
    debruyne: { skin: 1, hair: 'ginger', cut: 'short', beard: 0.3, h: 181 },
    yamal: { skin: 4, hair: 'dark', tips: '#cfa55c', cut: 'curly', h: 180, foot: 0 },
    haaland: { skin: 1, hair: 'blond', cut: 'bun', h: 195, foot: 0 },
    mbappe: { skin: 5, hair: 'black', cut: 'buzz', h: 178 },
    oblak: { skin: 2, hair: 'dark', cut: 'short', beard: 0.7, h: 188 },
    theo: { skin: 3, hair: 'dark', cut: 'fade', beard: 0.7, h: 184, foot: 0 },
    kimminjae: { skin: 3, hair: 'black', cut: 'short', h: 190 },
    bastoni: { skin: 2, hair: 'dark', cut: 'short', beard: 0.3, h: 190, foot: 0 },
    davies: { skin: 6, hair: 'black', cut: 'curly', beard: 0.3, h: 183, foot: 0 },
    leekangin: { skin: 3, hair: 'black', cut: 'mop', h: 173, foot: 0 },
    rice: { skin: 2, hair: 'brown', cut: 'short', beard: 0.35, h: 188 },
    dejong: { skin: 1, hair: 'light', cut: 'short', h: 181 },
    bernardo: { skin: 2, hair: 'dark', cut: 'short', beard: 0.8, h: 173, foot: 0 },
    leao: { skin: 5, hair: 'black', cut: 'curly', beard: 0.25, h: 188 },
    son: { skin: 3, hair: 'black', cut: 'mop', h: 184 },
  };
  const PLAIN = { skin: 3, hair: 'dark', cut: 'short', beard: 0, h: 182, foot: 1 };
  const REFEREE = { ...PLAIN, h: 180 };
  const full = {};
  Object.keys(LIST).forEach((id) => { full[id] = { ...PLAIN, ...LIST[id] }; });
  const get = (id) => full[id] || PLAIN;

  const api = { get, has: (id) => id in full, REFEREE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Looks = api;
})(typeof window !== 'undefined' ? window : globalThis);
