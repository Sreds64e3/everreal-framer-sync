
const axios = require("axios");

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  
const expectedToken = process.env.CONNECTION_TEST_TOKEN;
const suppliedToken = req.headers["x-connection-test-token"];

if (!expectedToken || suppliedToken !== expectedToken) {
  return res.status(401).json({ error: "Unauthorized" });
}
  const results = {
    supabase: { status: "NOT_TESTED" },
    flutterwave: { status: "NOT_TESTED" },
  };

  // Supabase read-only connection test
  try {
    const { SUPABASE_URL, SUPABASE_SECRET_KEY } = process.env;

    if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
      throw new Error("Required environment variables are missing");
    }

    const response = await axios.get(
      `${SUPABASE_URL.replace(/\/$/, "")}/rest/v1/clients?select=id&limit=1`,
      {
        headers: {
          apikey: SUPABASE_SECRET_KEY,
        },
        timeout: 10000,
      }
    );

    results.supabase = {
      status: "PASS",
      http_status: response.status,
    };
  } catch (error) {
    results.supabase = {
      status: "FAIL",
      http_status: error.response?.status || null,
      error: error.response?.status
        ? "Supabase rejected the request or denied table access"
        : "Connection or environment configuration error",
    };
  }

  // Flutterwave read-only connection test
  try {
    const key = process.env.FLW_SECRET_KEY;

    if (!key) {
      throw new Error("FLW_SECRET_KEY is missing");
    }

    const today = new Date().toISOString().slice(0, 10);

    const response = await axios.get(
      "https://api.flutterwave.com/v3/transactions",
      {
        params: {
          from: today,
          to: today,
          page: 1,
        },
        headers: {
          Authorization: `Bearer ${key}`,
        },
        timeout: 15000,
      }
    );

    results.flutterwave = {
      status: "PASS",
      http_status: response.status,
      credential_type: key.startsWith("FLWSECK_TEST-")
        ? "TEST"
        : key.startsWith("FLWSECK-")
        ? "LIVE"
        : "UNKNOWN",
    };
  } catch (error) {
    results.flutterwave = {
      status: "FAIL",
      http_status: error.response?.status || null,
      credential_type: process.env.FLW_SECRET_KEY?.startsWith("FLWSECK_TEST-")
        ? "TEST"
        : process.env.FLW_SECRET_KEY?.startsWith("FLWSECK-")
        ? "LIVE"
        : "UNKNOWN",
      error: error.response?.status
        ? "Flutterwave rejected the API request"
        : "Connection or environment configuration error",
    };
  }

  return res.status(200).json({
    message: "Connection test completed",
    results,
  });
};
