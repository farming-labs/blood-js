const scalars = ["i32", "u32", "i64", "u64", "f64", "f32", "bool"] as const
export type ScalarType = (typeof scalars)[number]
export type PlainType = ScalarType | "str" | "[u8]" | "()" | "Vec<u8>"
type OptionType = `Option<${ScalarType}>`
export type BloodType = PlainType | OptionType

export function isScalar(type: unknown): type is ScalarType {
  return scalars.some((scalar) => scalar === type)
}

export function isOption(type: BloodType): type is OptionType {
  return type.startsWith("Option<")
}

export function baseType(type: BloodType): PlainType {
  return isOption(type) ? (type.slice(7, -1) as ScalarType) : type
}

export interface Parameter {
  name: string
  type: BloodType
}

export interface BloodFunction {
  name: string
  params: Parameter[]
  result: BloodType
}

export interface BloodModule {
  namespace: string
  functions: BloodFunction[]
}
