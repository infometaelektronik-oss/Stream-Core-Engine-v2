async function main() {
  const res = await fetch("https://www.kanald.com.tr/arka-sokaklar/bolumler/arka-sokaklar-750-bolum", {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" }
  });
  const html = await res.text();
  const m3u8s = html.match(/https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*/gi);
  console.log("m3u8s:", m3u8s);
  const daion = html.match(/https?:\/\/[^\s"'<>]*daioncdn[^\s"'<>]*/gi);
  console.log("daion:", daion);
  const iframes = html.match(/<iframe[^>]+src=["']([^"']+)["']/gi);
  console.log("iframes:", iframes);
}
main();
