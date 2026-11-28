export function isParameterStateName(name) {
  return name === 'time' || name === 'frame'
}

export function isStateParameter(value) {
  return value?.type === 'StateParameter' && isParameterStateName(value.name)
}
