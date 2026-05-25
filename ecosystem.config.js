module.exports = {
  apps: [
    {
      name: "redline",
      script: "bun",
      args: "run start -- -p 3870",
      cwd: "/home/deploy/redline",
      exec_mode: "fork",
      autorestart: true,
      max_memory_restart: "1G",
      env: {
        NODE_ENV: "production",
      },
    },
    {
      name: "redline-worker",
      script: "node",
      args: "--experimental-strip-types --no-warnings worker.ts",
      cwd: "/home/deploy/redline",
      exec_mode: "fork",
      autorestart: true,
      kill_timeout: 35000,
      max_memory_restart: "2G",
      env: {
        NODE_ENV: "production",
        REDLINE_WORKER_CONCURRENCY: "3",
      },
    },
  ],
};
