CREATE TABLE site_cameras (
  site_id TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  rtsp_url TEXT NOT NULL CHECK (rtsp_url ~* '^rtsps?://'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
