import { Text, View } from "react-native";

/**
 * LumaMusic wordmark rendered as styled text (navy Luma, coral Mu, navy sic,
 * lime dot on cream) matching Aarav's logo. Text instead of a binary asset
 * keeps it crisp at every size and reviewable in diffs.
 */
export function LumaWordmark({ height = 15 }: { height?: number }) {
  const fontSize = height * 0.92;
  return (
    <View
      accessibilityLabel="LumaMusic"
      style={{
        height,
        paddingHorizontal: height * 0.45,
        borderRadius: height * 0.32,
        backgroundColor: "#EFE0C8",
        alignItems: "center",
        justifyContent: "center"
      }}
    >
      <Text
        style={{ fontSize, lineHeight: height, fontWeight: "800", letterSpacing: -fontSize * 0.04, includeFontPadding: false }}
        numberOfLines={1}
      >
        <Text style={{ color: "#14213D" }}>Luma</Text>
        <Text style={{ color: "#E4572E" }}>Mu</Text>
        <Text style={{ color: "#14213D" }}>sic</Text>
        <Text style={{ color: "#A8C256" }}>.</Text>
      </Text>
    </View>
  );
}
