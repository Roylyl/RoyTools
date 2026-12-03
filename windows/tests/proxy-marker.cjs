// Start on the isolated network's second machine, specifying its test adapter IPv4 address.
const http = require("node:http");
const net = require("node:net");
const [host, portText = "17389"] = process.argv.slice(2);
const port = Number(portText);
if (!net.isIPv4(host || "") || host === "0.0.0.0" || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw Error("请指定测试网卡IPv4地址和有效端口。");
}
http.createServer((req,res) => {
  const url = new URL(req.url,"http://localhost");
  const marker = url.searchParams.get("marker") || "";
  const hold = Number(url.searchParams.get("hold")) || 0;
  if (req.method !== "GET" || !/^[a-f0-9]{32}$/.test(marker) || hold < 0 || hold > 10000) {
    res.writeHead(400); res.end(); return;
  }
  res.writeHead(200,{"Content-Type":"text/plain", "Cache-Control":"no-store", "Content-Length":marker.length});
  res.write(marker[0]);
  const timer = setTimeout(()=>res.end(marker.slice(1)),hold);
  res.once("close",()=>clearTimeout(timer));
}).listen(port,host,()=>console.log("RoyTools隔离测试端点 http://"+host+":"+port));

