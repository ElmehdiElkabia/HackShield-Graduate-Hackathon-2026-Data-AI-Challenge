
import { NextResponse } from "next/server";

export async function GET() {
  try {
    const response = await fetch(
      `${process.env.AI_ENGINE_URL}/health`,
      {
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      }
    );

    if (!response.ok) {
      throw new Error("AI engine unavailable");
    }

    const data = await response.json();

    return NextResponse.json(data);
  } catch {
    return NextResponse.json(
      {
        service: "vericlaim-ai-engine",
        status: "unavailable",
      },
      { status: 503 }
    );
  }
}
