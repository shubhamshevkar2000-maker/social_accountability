import { Text, View } from 'react-native';

export default function MapTabScreen() {
  return (
    <View className="flex-1 items-center justify-center bg-slate-50 px-6">
      <Text className="text-xl font-bold text-slate-900">Issue Map</Text>
      <Text className="mt-2 text-center text-sm text-slate-600">
        Interactive map pins arrive in TASK-017.
      </Text>
    </View>
  );
}
