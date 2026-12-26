import type { PublicSeminar } from "./publicSeminar";

const seatText = (seminar: PublicSeminar) => {
  if (seminar.availability === "closed") return "Registration closed";
  if (seminar.availability === "full") return "Full";
  return seminar.seatsLeft <= 10
    ? `${seminar.seatsLeft} seat${seminar.seatsLeft === 1 ? "" : "s"} left`
    : "Seats available";
};

export default function SeminarPicker({
  seminars,
  failed,
  selectedId,
  booked,
  onSelect,
  onRetry,
}: {
  /** Null while loading. */
  seminars: PublicSeminar[] | null;
  failed: boolean;
  selectedId: string;
  /** Already registered: shown for reference, no longer selectable. */
  booked: boolean;
  onSelect: (id: string) => void;
  onRetry: () => void;
}) {
  return (
    <fieldset className="seminar-picker">
      <legend>{booked ? "Your seminar" : "Choose your seminar *"}</legend>

      {failed && !booked && (
        <p className="seminar-picker-note" role="alert">
          The seminars could not be loaded.{" "}
          <button type="button" onClick={onRetry}>Try again</button>
        </p>
      )}
      {!seminars && !failed && <p className="seminar-picker-note">Loading seminars…</p>}
      {seminars?.length === 0 && (
        <p className="seminar-picker-note">
          No seminars are open for registration right now. Please check back soon.
        </p>
      )}

      {seminars?.map((seminar) => (
        <label
          key={seminar.id}
          className={`seminar-choice${selectedId === seminar.id ? " selected" : ""}${
            booked || seminar.availability === "open" ? "" : " unavailable"
          }`}
        >
          <input
            type="radio"
            name="seminarId"
            value={seminar.id}
            checked={selectedId === seminar.id}
            disabled={booked || seminar.availability !== "open"}
            onChange={() => onSelect(seminar.id)}
            required
          />
          <span>
            <strong>{seminar.title}</strong>
            <span className="seminar-choice-time">{seminar.schedule}</span>
            {seminar.description && <span className="seminar-choice-text">{seminar.description}</span>}
            {!booked && <span className="seminar-choice-seats">{seatText(seminar)}</span>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
