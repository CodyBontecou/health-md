import { fixed } from './android-v7-preview-presentation.js';

export type V7UnitPreference = 'METRIC' | 'IMPERIAL';

export function v7Units(preference: V7UnitPreference) {
  const imperial = preference === 'IMPERIAL';
  const weight = (kilograms: number) => imperial ? kilograms * 2.20462 : kilograms;
  const height = (meters: number) => meters * (imperial ? 39.3701 : 100);
  const temperature = (celsius: number) => imperial ? celsius * 9 / 5 + 32 : celsius;
  const volume = (liters: number) => imperial ? liters * 33.814 : liters;
  const distance = (meters: number) => meters / (imperial ? 1609.344 : 1000);
  const weightUnit = imperial ? 'lbs' : 'kg';
  const heightUnit = imperial ? 'ft/in' : 'cm';
  const temperatureUnit = imperial ? '°F' : '°C';
  const distanceUnit = imperial ? 'mi' : 'km';
  return {
    preference,
    weight,
    height,
    temperature,
    volume,
    distance,
    weightUnit,
    heightUnit,
    temperatureUnit,
    distanceUnit,
    weightText: (kilograms: number) => fixed(weight(kilograms), 1) + ' ' + weightUnit,
    heightText: (meters: number) => {
      const reading = height(meters);
      return imperial ? Math.trunc(reading / 12) + "'" + Math.trunc(reading % 12) + '"' : fixed(reading, 1) + ' cm';
    },
    temperatureText: (celsius: number) => fixed(temperature(celsius), 1) + temperatureUnit,
    volumeText: (liters: number) => fixed(volume(liters), imperial ? 1 : 2) + (imperial ? ' oz' : ' L'),
    distanceText: (meters: number) => {
      const reading = distance(meters);
      return reading >= (imperial ? 0.1 : 1) ? fixed(reading, 2) + ' ' + distanceUnit
        : imperial ? Math.trunc(meters * 3.28084) + ' ft' : Math.trunc(meters) + ' m';
    },
    speedText: (metersPerSecond: number) =>
      fixed(metersPerSecond * (imperial ? 2.23694 : 3.6), 1) + (imperial ? ' mph' : ' km/h'),
  };
}

export type V7Units = ReturnType<typeof v7Units>;
export const metricV7Units = v7Units('METRIC');
