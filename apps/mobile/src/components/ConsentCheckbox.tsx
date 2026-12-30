import { Pressable, Text, View } from 'react-native';

export interface ConsentCheckboxProps {
  checked: boolean;
  onToggle: () => void;
  testID?: string;
}

/** Explicit 18+ age declaration and privacy consent control (FR-001, docs/01 §2.1). */
export function ConsentCheckbox({ checked, onToggle, testID }: ConsentCheckboxProps) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      testID={testID ?? 'consent-checkbox'}
      onPress={onToggle}
      className="flex-row items-start gap-3 rounded-xl border border-slate-300 bg-white p-4"
    >
      <View
        className={`mt-0.5 h-5 w-5 items-center justify-center rounded border ${
          checked ? 'border-emerald-700 bg-emerald-700' : 'border-slate-400 bg-white'
        }`}
      >
        {checked ? <Text className="text-xs font-bold text-white">✓</Text> : null}
      </View>
      <Text className="flex-1 text-sm leading-5 text-slate-700">
        I confirm that I am <Text className="font-semibold text-slate-900">18 years or older</Text>{' '}
        and agree to the CivicPulse Privacy Notice &amp; Terms of Use (DPDP Act consent).
      </Text>
    </Pressable>
  );
}
