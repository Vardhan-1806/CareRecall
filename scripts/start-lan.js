import '../lib/load-env.js';
import os from 'node:os';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const isPrivateIpv4 = (address) => /^192\.168\./.test(address)
  || /^10\./.test(address)
  || /^172\.(1[6-9]|2\d|3[01])\./.test(address);
const skippedInterface = /virtual|vEthernet|hyper-v|wsl|docker|vmware|loopback|bluetooth|tunnel/i;
const networkCandidates = Object.entries(os.networkInterfaces())
  .filter(([name]) => !skippedInterface.test(name))
  .flatMap(([name, addresses]) => (addresses || [])
    .filter((entry) => entry.family === 'IPv4' && !entry.internal && isPrivateIpv4(entry.address))
    .map((entry) => ({ name, address: entry.address })));
const preferredAddress = process.env.CARE_RECALL_LAN_IP;
const lanAddress = preferredAddress || networkCandidates.find(({ name }) => /wi-?fi|wlan/i.test(name))?.address || networkCandidates[0]?.address;

if (!lanAddress || !isPrivateIpv4(lanAddress)) {
  console.error('Could not find a private Wi-Fi/LAN IPv4 address. Set CARE_RECALL_LAN_IP to this computer’s private Wi-Fi IPv4 address and run npm.cmd run start:lan again.');
  process.exit(1);
}

const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('PORT must be a valid TCP port number before starting the LAN demo.');
  process.exit(1);
}

const environment = {
  ...process.env,
  HOST: '0.0.0.0',
  PORT: String(port),
  APP_BASE_URL: `http://${lanAddress}:${port}`,
};

console.log(`Phone QR links will use ${environment.APP_BASE_URL}`);
console.log('Keep the laptop and phone on the same trusted Wi-Fi. Use fictional data only.');
console.log('If the phone cannot connect, allow Node.js through Windows Firewall on a private network.');

const server = spawn(process.execPath, ['server.js'], { cwd: projectRoot, env: environment, stdio: 'inherit' });
server.on('error', (error) => {
  console.error(`Could not start the CareRecall server: ${error.message}`);
  process.exitCode = 1;
});
server.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exitCode = code ?? 1;
});
