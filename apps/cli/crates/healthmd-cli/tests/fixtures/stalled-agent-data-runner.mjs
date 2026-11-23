// Synthetic fault fixture. It attests, accepts a query, and never replies.
import { createInterface } from 'node:readline';

if (process.permission === undefined) process.exit(2);
const reader = createInterface({ input: process.stdin });
const lines = reader[Symbol.asyncIterator]();
const read = async () => JSON.parse((await lines.next()).value);
const write = value => process.stdout.write(JSON.stringify(value) + '\n');

if ((await read()).probe !== 1) process.exit(2);
write({ version: 1, loadedLibraries: process.report.getReport().sharedObjects });
if ((await read()).version !== 2) process.exit(2);
write({ ready: 1 });
if (typeof (await read()).request !== 'string') process.exit(2);
await new Promise(() => setInterval(() => {}, 1000));
