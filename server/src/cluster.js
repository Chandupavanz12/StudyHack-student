import cluster from 'node:cluster';
import os from 'node:os';

const workersCount = Math.max(
  1,
  Number(process.env.WEB_CONCURRENCY || process.env.CLUSTER_WORKERS || os.cpus().length || 2)
);

if (cluster.isPrimary) {
  cluster.schedulingPolicy = cluster.SCHED_RR;
  console.log(`[cluster] Primary ${process.pid} starting ${workersCount} workers for load balancing`);

  for (let i = 0; i < workersCount; i += 1) {
    cluster.fork();
  }

  cluster.on('exit', (worker, code, signal) => {
    console.warn(`[cluster] Worker ${worker.process.pid} exited (code=${code}, signal=${signal}). Restarting...`);
    cluster.fork();
  });
} else {
  await import('./index.js');
}
