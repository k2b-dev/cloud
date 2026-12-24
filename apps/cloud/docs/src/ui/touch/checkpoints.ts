export function checkpoint(index: number) {
  const station = [
    `<path fill="#405650" d="M66 70h160v185H66z"/><path fill="#759b8e" d="M74 78h144v177H74z"/><path fill="#c1d4cc" d="M92 96h108v75H92z"/><path fill="#f3f5e8" d="M92 96h24l51 75h-25zm36 0h8l51 75h-8z" opacity=".55"/><rect x="83" y="188" width="126" height="9" rx="4" fill="#485750"/><path fill="#267260" d="M109 22h76v38h-76z"/><path stroke="#fff" stroke-width="4" fill="none" d="M116 36h18m-10-8-8 8 8 8m38-16h12v27h-12m-7-11-8-8 11-2 5 5m-8 5-7 9m7-9 12 9"/><circle cx="153" cy="29" r="3" fill="white"/><g fill="#c09167"><rect x="267" y="170" width="87" height="83"/><rect x="285" y="116" width="61" height="53"/></g><path fill="#a07250" d="M308 171h11v82h-11zm1-55h10v53h-10z"/>`,
    `<rect x="130" y="72" width="120" height="160" fill="#c9d1c9" rx="6"/><path d="M190 110q-59-21-46 65" fill="none" stroke="#394640" stroke-width="8"/><rect x="165" y="110" width="54" height="110" rx="19" fill="#bf493c"/><path fill="#34413b" d="M184 111V93l42-4-1 7-25 5v10zM143 155l11 30-18-1z"/><rect x="171" y="130" width="40" height="62" rx="6" fill="#ffefdb"/><path stroke="#a86455" stroke-width="4" d="M179 145h24m-24 9h24m-24 9h18"/><rect x="161" y="12" width="63" height="52" rx="5" fill="#bf493c"/><path fill="white" d="M181 48v-9l7-10 4 11 7-17q22 28-5 32z"/>`,
    `<rect x="98" y="57" width="182" height="156" fill="#c7cec4" rx="7"/><rect x="114" y="66" width="156" height="136" fill="#548471" rx="9"/><path fill="#f6faf8" d="M181 99h23v23h24v23h-24v23h-23v-23h-24v-23h24Z"/><path fill="#e1e9df" d="M249 115h7v36h-7z"/>`,
    `<path fill="#495e58" d="M42 35h286v169H42z"/><path fill="#a4c7cb" d="M51 44h268v151H51z"/><circle cx="248" cy="98" r="35" fill="#f4e3b1"/><path fill="#779688" d="M51 174q55-72 129-8t139-20v49H51z"/><path stroke="#495e58" stroke-width="8" d="M185 40v163M48 120h273"/><path fill="#e6c19a" d="M30 205h315v14H30z"/>`,
  ];
  return (
    "data:image/svg+xml," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 380 300"><path fill="#e0e6df" d="M0 0h380v300H0z"/><path fill="#c3ccc4" d="M0 240h380v60H0z"/><path fill="#aebaaf" d="M0 240h380v7H0z"/><path stroke="#a8b7ae" fill="none" d="M0 274h380m-327 26 74-53m148 53-32-53"/><path fill="#f2f4eb" d="M0 0h255L0 160Z" opacity=".62"/>${station[index]}</svg>`,
    )
  );
}
