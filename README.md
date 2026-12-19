# TRKY 1001 · Modular Trading Indicator Dashboard v2 (Netlify + Python)

## What's Updated in v2
- **Solid Bear Regime Wash:** Switched from vertical histogram bars to a stepped area wash so red bear-regime shading renders cleanly at every zoom level (6M–3Y) with zero striping.
- **Zero-Overlap Markers:** Shortened trade signals to `LONG` / `EXIT`, switched Major Top / Kerb Top / Major Bottom markers to crisp icon-only shapes, and added a **Top / Bottom Icons** toggle right above the chart.
- **Responsive Topbar Fix:** Eliminated right-edge button clipping on narrower screens.

## Deploy via GitHub -> Netlify (Live Data Enabled)
1. Unzip `trky-dashboard-netlify-v2.zip` and open the `trky-dashboard-netlify` folder.
2. Upload the contents (`index.html`, `netlify.toml`, `assets/`, `netlify/`, `python-backend/`, etc.) directly to the root of a new GitHub repository.
3. In Netlify, choose **Add new site -> Import an existing project -> GitHub** and pick your repository.
4. Leave **Build command** blank, set **Publish directory** to `.`, and click **Deploy**.
