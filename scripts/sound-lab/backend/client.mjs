import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { backend, image, prepare } from './setup.mjs';

export class NativeBackend {
  process;
  waiting = [];
  starting;
  lastFailure;
  closed = false;
  async start() {
    const found = await new Promise((resolve) => {
      const proc = spawn('docker', ['image', 'inspect', image], { stdio: 'ignore' });
      proc.on('error', () => resolve(false));
      proc.on('close', (code) => resolve(code === 0));
    });
    if (!found) {
      try {
        await prepare();
      } catch (error) {
        throw Error('Unable to set up the native backend. Start Docker and run npm run sound:setup. ' + error.message);
      }
    }
    if (this.closed) throw Error('Lab session is closed');
    const proc = spawn(
      'docker',
      ['run', '--rm', '-i', '--network', 'none', '-v', backend + ':/lab:ro', image],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    );
    this.process = proc;
    const fail = (error) => {
      if (this.process !== proc) return;
      this.process = undefined;
      this.starting = undefined;
      this.waiting.splice(0).forEach((pending) => pending.reject(error));
    };
    proc.on('error', fail);
    proc.stdin.on('error', fail);
    proc.on('close', (code) => fail(Error('Native backend exited with code ' + code)));
    createInterface({ input: proc.stdout }).on('line', (line) => {
      const pending = this.waiting.shift();
      if (!pending) return;
      try {
        const response = JSON.parse(line);
        if (response.error) throw Error(response.error);
        pending.resolve(response.value);
      } catch (error) {
        pending.reject(error);
      }
    });
  }
  async request(body) {
    if (this.closed) throw Error('Lab session is closed');
    if (this.lastFailure && Date.now() - this.lastFailure.at < 10000) throw this.lastFailure.error;
    try {
      await (this.starting ??= this.start());
      this.lastFailure = undefined;
    } catch (error) {
      this.lastFailure = { at: Date.now(), error };
      this.starting = undefined;
      throw error;
    }
    return new Promise((resolve, reject) => {
      if (!this.process) return reject(Error('Unable to connect to the local backend'));
      this.waiting.push({ resolve, reject });
      this.process.stdin.write(JSON.stringify(body) + '\n');
    });
  }
  close() {
    this.closed = true;
    this.process?.stdin.end();
  }
}
