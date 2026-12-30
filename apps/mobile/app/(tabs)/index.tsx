import { Text, View } from 'react-native';

export default function FeedTabScreen() {
  return (
    <View className="flex-1 items-center justify-center bg-slate-50 px-6">
      <Text className="text-xl font-bold text-slate-900">Nearby Feed</Text>
      <Text className="mt-2 text-center text-sm text-slate-600">
        Browsing nearby civic issues arrives in TASK-017. No login required to browse.
      </Text>
    </View>
  );
}
