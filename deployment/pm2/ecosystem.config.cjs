// Copy to /srv/starsteps/shared/. Secrets stay in shared/api.env.
// Exactly one process: rate limits are kept in memory.
module.exports = {
  apps: [{
    name: "starsteps-api",
    cwd: "/srv/starsteps/current/server",
    script: "dist/server.js",
    exec_mode: "fork",
    instances: 1,
    // One provider call can take 20 seconds. PM2 waits only as long as needed.
    kill_timeout: 60000,
    exp_backoff_restart_delay: 1000,
    max_memory_restart: "500M",
    time: true,
    env: { NODE_ENV: "production" },
  }],
};
