import type { Option } from "./components/Picklist";

const AREAS: Record<string, Record<string, string>> = {
  "United States": { "us-east-1": "N. Virginia", "us-east-2": "Ohio", "us-west-1": "N. California", "us-west-2": "Oregon" },
  Europe: {
    "eu-central-1": "Frankfurt", "eu-central-2": "Zurich", "eu-north-1": "Stockholm", "eu-south-1": "Milan",
    "eu-south-2": "Spain", "eu-west-1": "Ireland", "eu-west-2": "London", "eu-west-3": "Paris",
  },
  "Asia Pacific": {
    "ap-east-1": "Hong Kong", "ap-east-2": "Taipei", "ap-northeast-1": "Tokyo", "ap-northeast-2": "Seoul",
    "ap-northeast-3": "Osaka", "ap-south-1": "Mumbai", "ap-south-2": "Hyderabad", "ap-southeast-1": "Singapore",
    "ap-southeast-2": "Sydney", "ap-southeast-3": "Jakarta", "ap-southeast-4": "Melbourne", "ap-southeast-5": "Malaysia",
    "ap-southeast-6": "New Zealand", "ap-southeast-7": "Thailand",
  },
  Americas: { "ca-central-1": "Canada Central", "ca-west-1": "Calgary", "mx-central-1": "Mexico", "sa-east-1": "São Paulo" },
  "Middle East and Africa": { "af-south-1": "Cape Town", "il-central-1": "Tel Aviv", "me-central-1": "UAE", "me-south-1": "Bahrain" },
  "AWS GovCloud": { "us-gov-east-1": "GovCloud East", "us-gov-west-1": "GovCloud West" },
};

const REGIONS: Option[] = Object.entries(AREAS).flatMap(([group, regions]) =>
  Object.entries(regions).map(([value, label]) => ({ value, label, detail: value, group })));

/** Every region, plus the current one if it is too new to be listed above. */
export const regionOptions = (current: string | null): Option[] =>
  !current || REGIONS.some((r) => r.value === current) ? REGIONS : [{ value: current, label: current }, ...REGIONS];

export const regionName = (code: string) => REGIONS.find((r) => r.value === code)?.label ?? code;
