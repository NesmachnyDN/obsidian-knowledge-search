import { parentPort, workerData } from 'node:worker_threads';
import { projectCandidate, type ProbeInput } from './project';
if (!parentPort) throw new Error('comparison worker required');
parentPort.postMessage(projectCandidate(workerData as ProbeInput));
