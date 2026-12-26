// Copy to /srv/starsteps/shared/. Secrets stay in shared/api.env.
// Exactly one process: rate limits are kept in memory.
module.exports = {
  apps: [{
    name: "starsteps-api",
    cwd: "/srv/starsteps/current/server",
    script: "dist/server.js",
    exec_mode: "fork",
    instances: 1,
    kill_timeout: 15000,
    exp_backoff_restart_delay: 1000,
    max_memory_restart: "500M",
    time: true,
    env: { NODE_ENV: "production" },
  }],
};
