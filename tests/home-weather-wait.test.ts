import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const outboundFetch = vi.fn();
vi.mock("@/core/net/outbound", () => ({ outboundFetch: (...a: unknown[]) => outboundFetch(...a) }));

const answer = (temp: number) =>
  Response.json({
    current: { temperature_2m: temp, apparent_temperature: temp, weather_code: 0, is_day: 1 },
    daily: { time: ["2026-12-30"], weather_code: [0], temperature_2m_max: [temp], temperature_2m_min: [temp], precipitation_probability_max: [0] },
  });

describe("waiting for the weather", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ now: new Date("2026-12-30T15:00:00Z") });
    vi.stubEnv("HOME_WEATHER", "Home|40|-75");
    outboundFetch.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("holds a page 1.5 s at most when the service hangs", async () => {
    outboundFetch.mockReturnValue(new Promise(() => {}));
    const { homeWeather } = await import("@/core/weather/home-weather");
    const page = homeWeather();
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(page).resolves.toBeNull();
  });

  it("shows the older copy at once and picks up the new one", async () => {
    outboundFetch.mockResolvedValueOnce(answer(40)).mockResolvedValueOnce(answer(50));
    const { homeWeather } = await import("@/core/weather/home-weather");
    expect((await homeWeather())?.now.temp).toBe(40);
    vi.advanceTimersByTime(20 * 60_000);
    expect((await homeWeather())?.now.temp).toBe(40);
    await vi.advanceTimersByTimeAsync(0);
    expect((await homeWeather())?.now.temp).toBe(50);
  });

  it("leaves the service alone for a minute after a failure", async () => {
    outboundFetch.mockRejectedValue(new Error("down"));
    const { homeWeather } = await import("@/core/weather/home-weather");
    expect(await homeWeather()).toBeNull();
    expect(await homeWeather()).toBeNull();
    expect(outboundFetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(61_000);
    await homeWeather();
    expect(outboundFetch).toHaveBeenCalledTimes(2);
  });
});
