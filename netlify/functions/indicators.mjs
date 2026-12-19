export default async () => {
  const catalog = [
    {
      id: "trky_1001_v3",
      name: "TRKY 1001 DAY v3",
      description:
        "VIX3M/VIX Hull MA strategy with RSP/SPY breadth & FRED HY OAS credit regime hysteresis, cooldown, and V-bottom washout bypass."
    }
  ];

  return new Response(JSON.stringify(catalog), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=300"
    }
  });
};
